/**
 * QR settings for a text. A post-quantum Gloam address (gloamr2, 1674
 * characters), or a request link that holds one, makes a code of about 150
 * modules a side: at the usual size those are under a pixel each and no camera
 * reads them. A text that long gets a larger code and the lowest error
 * correction, which leaves the most room for the modules.
 */
export const QR_DENSE_FROM = 600;

export function qrIsDense(text: string): boolean {
  return text.length > QR_DENSE_FROM;
}

export function qrErrorCorrection(text: string): "L" | "M" {
  return qrIsDense(text) ? "L" : "M";
}
