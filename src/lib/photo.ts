/** Shrinks a phone photo to a JPEG data URL small enough to store with the match. */
const MAX_CHARS = 880_000; // functions/src/matches.ts refuses more than 900,000

export async function shrinkPhoto(file: File): Promise<string> {
  // createImageBitmap applies the photo's own rotation.
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  for (const [side, quality] of [[1600, 0.75], [1200, 0.65], [900, 0.55]] as const) {
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.length <= MAX_CHARS) return url;
  }
  throw new Error('too large');
}
