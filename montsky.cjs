const Jimp = require("jimp");
(async () => {
  const n = await Jimp.read("../../ui/src/assets/night-sky.jpg");
  const d = await Jimp.read("../../ui/src/assets/day-sky.jpg");
  n.scale(3); d.scale(3);
  const sheet = new Jimp(n.bitmap.width + 16, n.bitmap.height * 2 + 24, 0x808080ff);
  sheet.composite(n, 8, 8);
  sheet.composite(d, 8, n.bitmap.height + 16);
  await sheet.writeAsync("../sky-montage.png");
  console.log("ok");
})().catch((e) => { console.error(e.message); process.exit(1); });
