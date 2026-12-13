'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = process.argv[2];
const directory = process.argv[3];
const { IndexStore } = require(path.join(root, 'src/index-store'));
const { DriveServer } = require(path.join(root, 'src/webdav'));
let lastId = 0;
const disk = (id) => path.join(directory, `message-${id}`);

const storage = {
  novoEnvio() {
    const msgId = ++lastId;
    let size = 0;
    return {
      async escrever(bytes) {
        fs.appendFileSync(disk(msgId), bytes);
        size += bytes.length;
      },
      async concluir() { return { msgId, size }; },
      cancelar() { fs.rmSync(disk(msgId), { force: true }); },
    };
  },
  async *readRange(part, start, end) {
    yield* fs.createReadStream(disk(part.msgId), { start, end });
  },
  async deleteMessages(ids) {
    for (const id of ids) fs.rmSync(disk(id), { force: true });
  },
};

(async () => {
  const token = crypto.randomBytes(24).toString('hex');
  const index = new IndexStore(path.join(directory, 'indice.json'));
  const server = new DriveServer({ index, storage, token });
  const port = await server.listen(0);
  server.carenciaApagar = 0;
  fs.writeFileSync(path.join(directory, 'connection.json'), JSON.stringify({
    url: `http://127.0.0.1:${port}/`, username: 'tele2drive', password: token,
  }));
  process.stdin.resume();
  process.stdin.on('end', async () => {
    await server.close();
    index.saveNow();
    process.exit(0);
  });
})().catch((error) => { console.error(error); process.exit(1); });
