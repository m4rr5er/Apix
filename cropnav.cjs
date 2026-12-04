const Jimp = require("jimp");
(async () => {
  const img = await Jimp.read("../nav-check.png");
  img.crop(0, 60, 207, 150);
  img.scale(3);
  await img.writeAsync("../nav-crop.png");
  console.log("ok");
})().catch((e) => { console.error(e.message); process.exit(1); });
