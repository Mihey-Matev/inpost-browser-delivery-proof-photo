import net from "node:net";

// A small client for the Firefox remote control protocol.
export class Marionette {
  static async connect(port) {
    for (let i = 0; i < 100; i++) {
      try {
        const socket = await new Promise((resolve, reject) => {
          const s = net.connect(port, "127.0.0.1", () => resolve(s));
          s.once("error", reject);
        });
        return new Marionette(socket);
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error("Firefox did not start");
  }
  constructor(socket) {
    this.id = 0;
    this.waiting = new Map();
    let buffer = Buffer.alloc(0);
    socket.on("data", (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        const colon = buffer.indexOf(":");
        if (colon < 0) return;
        const size = Number(buffer.subarray(0, colon));
        if (buffer.length < colon + 1 + size) return;
        const message = JSON.parse(buffer.subarray(colon + 1, colon + 1 + size));
        buffer = buffer.subarray(colon + 1 + size);
        if (!Array.isArray(message)) continue;
        const [, id, error, result] = message;
        const { resolve, reject } = this.waiting.get(id);
        error ? reject(new Error(error.message)) : resolve(result);
      }
    });
    this.socket = socket;
  }
  send(name, params = {}) {
    const text = JSON.stringify([0, ++this.id, name, params]);
    this.socket.write(`${Buffer.byteLength(text)}:${text}`);
    return new Promise((resolve, reject) => this.waiting.set(this.id, { resolve, reject }));
  }
  async run(script) {
    return (await this.send("WebDriver:ExecuteScript", { script, args: [] })).value;
  }
  async until(script, what) {
    for (let i = 0; i < 50; i++) {
      const value = await this.run(script);
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`timeout: ${what}; box: ${await this.run("return document.querySelector('#inpost-photo-box')?.outerHTML.slice(0, 400)")}`);
  }
}
