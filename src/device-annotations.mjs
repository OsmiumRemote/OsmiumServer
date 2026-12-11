export const deviceAnnotationsPath = "/api/account/devices/annotations";
export const deviceAnnotationsBodyLimit = 2048;
export const deviceNoteLimit = 160;

const tagColors = new Set(["blue", "green", "orange", "red", "purple"]);

export function parseDeviceNote(value) {
  if (value === null) return null;
  if (typeof value !== "string" || !value.isWellFormed()) return undefined;
  const note = value.replace(/\r\n?/g, "\n").trim();
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(note) ||
      Array.from(note).length > deviceNoteLimit) return undefined;
  return note || null;
}

export function validDeviceTagColor(value) {
  return value === null || tagColors.has(value);
}
