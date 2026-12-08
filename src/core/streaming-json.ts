export interface StreamingJsonOptions {
  maxBytes: number;
  maxMetadataChars: number;
  signal?: AbortSignal;
  streamString(path: readonly (string | number)[]): boolean;
  consumeString(chunks: AsyncIterable<string>): Promise<unknown>;
}

/** Parse bounded JSON while handing selected string values to a backpressured consumer. */
export async function parseStreamingJson(
  body: ReadableStream<Uint8Array>,
  options: StreamingJsonOptions,
): Promise<unknown> {
  const reader = body.getReader();
  const abort = () => {
    void reader.cancel(options.signal?.reason).catch(() => undefined);
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const parser = new StreamingJsonReader(reader, options);
    const value = await parser.value([]);
    if ((await parser.nextNonWhitespace()) !== "") throw new SyntaxError("Trailing JSON content");
    options.signal?.throwIfAborted();
    return value;
  } finally {
    options.signal?.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

class StreamingJsonReader {
  private text = "";
  private position = 0;
  private bytes: Uint8Array = new Uint8Array(0);
  private bytePosition = 0;
  private totalBytes = 0;
  private metadataChars = 0;
  private ended = false;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly options: StreamingJsonOptions;

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>, options: StreamingJsonOptions) {
    this.reader = reader;
    this.options = options;
  }

  private charge(count: number): void {
    this.metadataChars += count;
    if (this.metadataChars > this.options.maxMetadataChars)
      throw new RangeError("JSON metadata exceeds its size limit");
  }

  private async peek(): Promise<string> {
    this.options.signal?.throwIfAborted();
    while (this.position === this.text.length && !this.ended) {
      if (this.bytePosition === this.bytes.length) {
        const next = await this.reader.read();
        this.options.signal?.throwIfAborted();
        if (next.done) {
          this.text = this.decoder.decode();
          this.position = 0;
          this.ended = true;
          break;
        }
        this.totalBytes += next.value.length;
        if (this.totalBytes > this.options.maxBytes) throw new RangeError("JSON response exceeds its size limit");
        this.bytes = next.value;
        this.bytePosition = 0;
      }
      const end = Math.min(this.bytePosition + 16 * 1024, this.bytes.length);
      this.text = this.decoder.decode(this.bytes.subarray(this.bytePosition, end), { stream: true });
      this.bytePosition = end;
      this.position = 0;
    }
    return this.text[this.position] ?? "";
  }

  private async take(metadata = true): Promise<string> {
    const character = await this.peek();
    if (!character) throw new SyntaxError("Unexpected end of JSON");
    this.position++;
    if (metadata) this.charge(1);
    return character;
  }

  async nextNonWhitespace(): Promise<string> {
    let character = await this.peek();
    while (character && " \t\r\n".includes(character)) {
      await this.take();
      character = await this.peek();
    }
    return character;
  }

  private async *stringChunks(): AsyncGenerator<string> {
    if ((await this.take()) !== '"') throw new SyntaxError("Expected JSON string");
    for (;;) {
      const character = await this.peek();
      if (!character) throw new SyntaxError("Unterminated JSON string");
      if (character === '"') {
        await this.take();
        return;
      }
      if (character === "\\") {
        let escape = (await this.take(false)) + (await this.take(false));
        if (escape === "\\u") for (let i = 0; i < 4; i++) escape += await this.take(false);
        yield JSON.parse(`"${escape}"`) as string;
        continue;
      }
      const start = this.position;
      while (this.position < this.text.length) {
        const code = this.text.charCodeAt(this.position);
        if (code === 34 || code === 92) break;
        if (code < 32) throw new SyntaxError("Control character in JSON string");
        this.position++;
      }
      yield this.text.slice(start, this.position);
    }
  }

  private async string(): Promise<string> {
    let value = "";
    for await (const chunk of this.stringChunks()) {
      this.charge(chunk.length);
      value += chunk;
    }
    return value;
  }

  async value(path: (string | number)[]): Promise<unknown> {
    if (path.length > 64) throw new RangeError("JSON nesting exceeds 64 levels");
    const character = await this.nextNonWhitespace();
    if (character === '"') {
      if (!this.options.streamString(path)) return this.string();
      const chunks = this.stringChunks();
      const value = await this.options.consumeString(chunks);
      if (!(await chunks.next()).done) throw new Error("JSON string consumer did not drain its input");
      return value;
    }
    if (character === "{" || character === "[") {
      const object = character === "{";
      const result: Record<string, unknown> | unknown[] = object ? Object.create(null) : [];
      const closing = object ? "}" : "]";
      await this.take();
      if ((await this.nextNonWhitespace()) === closing) {
        await this.take();
        return result;
      }
      for (let index = 0; ; index++) {
        const key = object ? await this.string() : index;
        if (object) {
          await this.nextNonWhitespace();
          if ((await this.take()) !== ":") throw new SyntaxError("Expected JSON colon");
        }
        const value = await this.value([...path, key]);
        Object.defineProperty(result, key, { value, writable: true, enumerable: true, configurable: true });
        await this.nextNonWhitespace();
        const delimiter = await this.take();
        if (delimiter === closing) return result;
        if (delimiter !== ",") throw new SyntaxError("Expected JSON comma");
        await this.nextNonWhitespace();
      }
    }
    let token = "";
    for (;;) {
      const next = await this.peek();
      if (!next || " \t\r\n,]}".includes(next)) break;
      token += await this.take();
      if (token.length > 128) throw new RangeError("JSON scalar exceeds its size limit");
    }
    const value: unknown = JSON.parse(token);
    if (value !== null && typeof value !== "boolean" && typeof value !== "number")
      throw new SyntaxError("Invalid JSON scalar");
    return value;
  }
}
