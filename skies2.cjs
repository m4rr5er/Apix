const Jimp = require("jimp");
(async () => {
  const img = await Jimp.read("../../ui/src/assets/night-sky-src.jpg");
  const tw = 114, th = 63, ar = tw / th;
  const w = img.bitmap.width, h = img.bitmap.height;
  let cw = w, ch = Math.round(w / ar);
  if (ch > h) { ch = h; cw = Math.round(h * ar); }
  // take the TOP sky band — pure starfield, no horizon glow
  img.crop(Math.round((w - cw) / 2), 0, cw, ch);
  img.resize(tw, th);
  img.quality(85);
  await img.writeAsync("../../ui/src/assets/night-sky.jpg");
  console.log("recropped");
})().catch((e) => { console.error(e.message); process.exit(1); });
