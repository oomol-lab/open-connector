import type { Socket } from "node:net";

// A small, stateful IMAP peer for the same UID, flag and literal exchanges
// over TLS from Node and workerd. No real credentials or internet access.
export function imapFixture(commands: string[]): (socket: Socket) => (line: string) => void {
  const folders = new Map([
    ["INBOX", ""],
    ["Trash", "\\Trash"],
    ["Drafts", "\\Drafts"],
    ["Sent", "\\Sent"],
    ["Archive", "\\Archive"],
  ]);
  const flags = new Map([
    [1, new Set<string>()],
    [2, new Set(["\\Seen"])],
    [3, new Set<string>()],
  ]);
  let source = "";
  return (socket) => {
    let mailbox = "";
    let pending: { tag: string; folder: string; size: number; value: string } | undefined;
    const reply = (line: string) => socket.write(line + "\r\n");
    reply("* OK IMAP4rev1 ready");
    return (line) => {
      if (pending) {
        const content = pending.value + line;
        if (Buffer.byteLength(content) < pending.size) {
          pending.value = content + "\r\n";
          return;
        }
        if (pending.folder === "Drafts") {
          source = content;
          flags.set(7, new Set(["\\Draft", "\\Seen"]));
        }
        reply(pending.tag + " OK [APPENDUID 42 7] appended");
        pending = undefined;
        return;
      }
      const [tag, command, ...args] = line.split(" ").map((word) => word.replaceAll('"', ""));
      commands.push(command === "UID" ? "UID " + args.slice(0, 2).join(" ") : command);
      let code = "";
      switch (command) {
        case "CAPABILITY":
          reply("* CAPABILITY IMAP4rev1 UIDPLUS MOVE SPECIAL-USE");
          break;
        case "LIST":
          if (args[1] === "") {
            reply('* LIST (\\Noselect) "/" ""');
            break;
          }
          for (const [path, role] of folders)
            if (args[1] === "*" || path === args[1]) reply("* LIST (" + role + ') "/" "' + path + '"');
          break;
        case "CREATE":
          folders.set(args[0], "");
          break;
        case "RENAME":
          folders.delete(args[0]);
          folders.set(args[1], "");
          break;
        case "DELETE":
          folders.delete(args[0]);
          break;
        case "STATUS":
          reply("* STATUS " + args[0] + " (MESSAGES 0 UIDVALIDITY 42)");
          break;
        case "SELECT":
        case "EXAMINE":
          mailbox = args[0];
          reply("* FLAGS (\\Seen \\Flagged \\Draft \\Deleted)");
          reply("* OK [UIDVALIDITY 42] valid");
          reply("* 3 EXISTS");
          code = command === "SELECT" ? "[READ-WRITE] " : "[READ-ONLY] ";
          break;
        case "APPEND":
          pending = { tag, folder: args[0], size: Number(/\{(\d+)\}/.exec(line)?.[1]), value: "" };
          reply("+ send literal");
          return;
        case "UID": {
          const [op, range] = args;
          const uids = range === "1:2" ? [1, 2] : range.split(",").map(Number);
          for (const uid of uids) {
            const current = flags.get(uid);
            if (!current) continue;
            const seq = mailbox === "Drafts" ? 1 : uid;
            if (op === "FETCH") {
              const items = ["UID " + uid, "FLAGS (" + [...current].join(" ") + ")"];
              if (line.includes("BODYSTRUCTURE"))
                items.push('BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 5 1)');
              if (line.includes("RFC822.SIZE")) items.push("RFC822.SIZE " + Buffer.byteLength(source));
              if (line.includes("BODY.PEEK[1]")) items.push("BODY[1]<0> {5}\r\nHello");
              if (line.includes("BODY.PEEK[]"))
                items.push("BODY[]<0> {" + Buffer.byteLength(source) + "}\r\n" + source);
              reply("* " + seq + " FETCH (" + items.join(" ") + ")");
            } else if (op === "STORE") {
              const flag = /\\\w+/.exec(line)?.[0];
              if (flag) {
                if (line.includes("+FLAGS")) current.add(flag);
                else current.delete(flag);
              }
            } else if (op === "MOVE" || op === "COPY") {
              code = "[COPYUID 42 " + uid + " " + (uid + 100) + "] ";
              if (op === "MOVE") {
                flags.delete(uid);
                reply("* " + seq + " EXPUNGE");
              }
            } else if (op === "EXPUNGE" && current.has("\\Deleted")) {
              flags.delete(uid);
              reply("* " + seq + " EXPUNGE");
            }
          }
          break;
        }
        case "LOGOUT":
          reply("* BYE");
          break;
      }
      reply(tag + " OK " + code + command + " completed");
    };
  };
}
