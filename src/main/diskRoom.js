// Is there room to install an update? The installer unpacks the new version next to the old one
// before replacing it (build/installer.nsh) and stops when that doesn't fit, so Steez checks first.
import fs from 'node:fs';

// Keep this above what the installer asks for (the app, ~460 MB, plus 300).
export const UPDATE_ROOM_MB = 900;

/** Room on the drive `dir` is on? Can't tell = yes: the installer checks again anyway. */
export function roomToUpdate(dir, needMb = UPDATE_ROOM_MB) {
  try {
    const s = fs.statfsSync(dir);
    return (s.bavail * s.bsize) / 1048576 >= needMb;
  } catch {
    return true;
  }
}
