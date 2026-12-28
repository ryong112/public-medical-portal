// Synthetic PowerPoint 97–2003 input. No Office installation or real team files.
// Two slides with separate drawings and a title placeholder on the master.
module.exports = function legacyPresentation({ encrypted = false } = {}) {
  const join = Buffer.concat;
  const words = (...values) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => bytes.writeUInt32LE(v >>> 0, 4 * i));
    return bytes;
  };
  const record = (type, data, flags = 0) => join([words((type << 16) | flags, data.length), data]);
  const records = (type, ...parts) => record(type, join(parts), 15);
  const ref = (id, slide) => record(1011, words(id, 0, 0, slide, 0));
  const box = (id, label, left, color, master = false) => {
    const fill = Buffer.alloc(6);
    fill.writeUInt16LE(385);
    fill.writeUInt32LE(color, 2);
    return records(0xf004,
      record(0xf00a, words(id, 0xa00), 0x12),
      record(0xf00b, fill, 0x13),
      record(0xf010, words(600, left, left + 2100, 1500)),
      record(0xf00d, join([record(3999, words(4)), record(4000, Buffer.from(label, 'utf16le'))])),
      master ? record(0xf011, record(3011, words(0, 1))) : Buffer.alloc(0));
  };
  const profile = record(1007, words(0, 0, 0, 0x80000000, 0, 7));
  const drawing = (...shapes) => records(1036, records(0xf002, ...shapes));
  const objects = [
    records(1000, record(1001, words(5760, 4320, 0, 0, 0, 0, 0, 0, 1, 0)),
      record(4080, ref(2, 0x80000000), 31), records(4080, ref(3, 256), ref(4, 257))),
    records(1016, drawing(box(1024, '마스터 제목 스타일 편집', 300, 0xffffff, true))),
    records(1006, profile, drawing(box(2048, '업무 구분', 300, 0x96e6ff), box(2049, '실적 42건', 3000, 0xd5f5aa))),
    records(1006, profile, drawing(box(3072, '다음 달 계획', 300, 0xffe5c4))),
  ];
  const offsets = objects.map((_, i) => join(objects.slice(0, i)).length);
  const directory = record(6002, words(1 | objects.length << 20, ...offsets));
  const edit = record(4085, words(257, 0, 0, join(objects).length, 1, 5, 0));
  const current = record(4086, words(20, encrypted ? 0xf3d1c4df : 0xe391c05f, join(objects).length + directory.length, 0, 0));

  // CFB v3: FAT, directory and two 4096-byte streams in regular sectors.
  const file = Buffer.alloc(19 * 512);
  const end = 0xfffffffe;
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(file);
  file.writeUInt16LE(3, 26);
  file.writeUInt16LE(0xfffe, 28);
  file.writeUInt16LE(9, 30);
  file.writeUInt16LE(6, 32);
  words(1, 1, 0, 4096, end, 0, end, 0, 0).copy(file, 44);
  file.fill(0xff, 80, 1024);
  words(0xfffffffd, end, 3, 4, 5, 6, 7, 8, 9, end, 11, 12, 13, 14, 15, 16, 17, end).copy(file, 512);
  function entry(n, name, start) {
    const pos = 1024 + n * 128;
    file.write(name, pos, 'utf16le');
    file.writeUInt16LE(2 * (name.length + 1), pos + 64);
    file[pos + 66] = n === 0 ? 5 : 2;
    file[pos + 67] = 1;
    words(-1, n === 1 ? 2 : -1, n === 0 ? 1 : -1).copy(file, pos + 68);
    words(start, n === 0 ? 0 : 4096).copy(file, pos + 116);
  }
  entry(0, 'Root Entry', end);
  entry(1, 'Current User', 2);
  entry(2, 'PowerPoint Document', 10);
  current.copy(file, 3 * 512);
  join([...objects, directory, edit]).copy(file, 11 * 512);
  return file;
};
