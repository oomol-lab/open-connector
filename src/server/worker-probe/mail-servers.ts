import type { Server, Socket } from "node:net";

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createSecureContext, createServer as createTlsServer, TLSSocket } from "node:tls";
import { imapFixture } from "./imap-fixture.ts";

function onLine(socket: Socket, handle: (line: string) => void): void {
  let input = "";
  socket.on("error", () => undefined);
  socket.on("data", (chunk: Buffer) => {
    input += chunk.toString();
    while (input.includes("\r\n")) {
      const end = input.indexOf("\r\n");
      const line = input.slice(0, end);
      input = input.slice(end + 2);
      handle(line);
    }
  });
}

interface TestMailServers {
  reset(): void;
  imap: Server;
  implicit: Server;
  upgrade: Server;
  refused: Server;
  commands: string[];
  messages: string[];
}

export function createMailServers(directory: string): TestMailServers {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "mail.key",
      "-out",
      "mail.pem",
      "-days",
      "1",
      "-subj",
      "/CN=mail.example.test",
      "-addext",
      "subjectAltName=DNS:mail.example.test,DNS:localhost",
    ],
    { cwd: directory, stdio: "ignore" },
  );
  const cert = { key: readFileSync(join(directory, "mail.key")), cert: readFileSync(join(directory, "mail.pem")) };
  const commands: string[] = [];
  const messages: string[] = [];
  let openImap = imapFixture(commands);
  function reset() {
    commands.length = 0;
    messages.length = 0;
    openImap = imapFixture(commands);
  }
  const imap = createTlsServer(cert, (socket) => onLine(socket, openImap(socket)));

  function smtp(socket: Socket, greet = true, refuseUpgrade = false): void {
    let message: string | undefined;
    if (greet) socket.write("220 localhost SMTP\r\n");
    onLine(socket, (line) => {
      if (message !== undefined) {
        if (line === ".") {
          messages.push(message);
          message = undefined;
          socket.write("250 OK\r\n");
        } else message += line + "\r\n";
        return;
      }
      const command = line.split(" ")[0];
      const secure = socket instanceof TLSSocket;
      commands.push(secure ? command : "clear:" + command);
      switch (command) {
        case "EHLO": {
          const capability = secure || refuseUpgrade ? "AUTH PLAIN" : "STARTTLS";
          socket.write(`250-localhost\r\n250-${capability}\r\n250 SIZE 10000000\r\n`);
          break;
        }
        case "STARTTLS":
          if (refuseUpgrade) {
            socket.write("502 STARTTLS not available\r\n");
            break;
          }
          socket.removeAllListeners("data");
          socket.write("220 Ready\r\n");
          smtp(new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(cert) }), false);
          break;
        case "AUTH":
          socket.write("235 Welcome\r\n");
          break;
        case "DATA":
          socket.write("354 Start\r\n");
          message = "";
          break;
        case "QUIT":
          socket.end("221 Bye\r\n");
          break;
        default:
          socket.write("250 OK\r\n");
      }
    });
  }
  const refused = createServer((socket) => smtp(socket, true, true));
  return {
    reset,
    imap,
    implicit: createTlsServer(cert, smtp),
    upgrade: createServer(smtp),
    refused,
    commands,
    messages,
  };
}
