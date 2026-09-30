// Paint a reference photo onto Maria's base head (face-transfer.js, in headless Chrome)
// and save the textures it produces:  node scripts/maria/paint_face.mjs <photo> <out dir>
import { readFileSync, writeFileSync } from 'node:fs';
import { openAvatarPage } from '../avatar-page.mjs';

const [photo, outDir] = process.argv.slice(2);
const page = await openAvatarPage({ character: 'maria', port: 8771, debugPort: 9371 });
// start from the unstyled Rocketbox model, not the finished Maria
await page.evaluate(`avatarTest.avatar.load({ kind: 'rocketbox', model: 'Female_Adult_02' }).then(() => true)`);
const dataUrl = 'data:image/png;base64,' + readFileSync(photo).toString('base64');
console.log('face transfer', JSON.stringify(await page.evaluate(`avatarTest.photo(${JSON.stringify(dataUrl)})`)));
const maps = await page.evaluate(`(() => {
  const m = avatarTest.avatar.materials;
  const url = (t, type, q) => {
    const im = t?.image;
    if (!im) return null;
    const c = im instanceof HTMLCanvasElement ? im : Object.assign(document.createElement('canvas'), { width: im.width, height: im.height });
    if (c !== im) c.getContext('2d').drawImage(im, 0, 0);
    return c.toDataURL(type, q);
  };
  return { head: url(m.head.map, 'image/jpeg', 0.94), body: url(m.body.map, 'image/png') };
})()`);
writeFileSync(`${outDir}/painted_head.jpg`, Buffer.from(maps.head.split(',')[1], 'base64'));
writeFileSync(`${outDir}/painted_body.png`, Buffer.from(maps.body.split(',')[1], 'base64'));
page.close();
process.exit(0);
