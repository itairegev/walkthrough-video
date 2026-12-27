// Keeps the skill's working files and videos out of the project's commits, each folder by a
// .gitignore of its own. The project's .gitignore is never touched.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const fileIn = async (dir) => {
  await mkdir(dir, { recursive: true });
  return path.join(dir, '.gitignore');
};

/**
 * Makes dir and has git ignore all that is in it. Its .gitignore is replaced every time, unread: a
 * saved session is in there, and a rule such as "!auth.json" would let git track it.
 */
export async function ignoreFolder(dir) {
  const file = await fileIn(dir);
  // removed first, so that a link there is not written through
  await rm(file, { force: true });
  await writeFile(file, '*\n');
}

/** For the videos: a .gitignore that is there already is the developer's choice, and is kept. */
export async function ignoreByDefault(dir) {
  try {
    await writeFile(await fileIn(dir), '*\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
