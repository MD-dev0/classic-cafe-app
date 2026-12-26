/*
 * Shared rules for the full backup format.
 *
 * A backup folder holds the SQLite snapshot (orders.db), config.json, menu.json
 * when present, the complete optional menu-photos and menu-versions folders,
 * and backup-manifest.json with a size and SHA-256 for every copied file. The
 * manifest is written last and the folder is renamed into place only after
 * every copy succeeded, so a half-written backup is never presented as a real
 * one.
 *
 * All reads and writes go through path checks here: manifest paths are relative,
 * stay inside the backup or restored folder, and symbolic links are refused.
 * This is the same containment rule the server applies to uploaded photo names.
 */
import { createHash } from 'node:crypto';
import {
  closeSync, constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync,
  openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { isInside } from './backup-paths.js';

export const MANIFEST_FILE = 'backup-manifest.json';
export const MANIFEST_FORMAT = 'classic-cafe-backup';
export const MANIFEST_VERSION = 1;
export const TOP_LEVEL_FILES = Object.freeze(['orders.db', 'config.json', 'menu.json']);
export const OPTIONAL_DIRS = Object.freeze(['menu-photos', 'menu-versions']);

/** SHA-256 of a file, streamed in fixed-size chunks so a large database is not loaded into memory. */
export function sha256File(file) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(file, 'r');
  try {
    let read;
    while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

/** A portable, relative path with no traversal, drive prefix, backslash or empty segment. */
export function isValidRelativePath(rel) {
  if (typeof rel !== 'string' || rel.length === 0) return false;
  if (rel.includes('\\') || rel.includes('\0')) return false;
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false;
  for (const segment of rel.split('/')) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (segment.includes(':')) return false;
  }
  return true;
}

export function isAllowedBackupFile(rel) {
  if (!isValidRelativePath(rel)) return false;
  if (TOP_LEVEL_FILES.includes(rel)) return true;
  return OPTIONAL_DIRS.some((dir) => rel.startsWith(`${dir}/`) && rel.length > dir.length + 1);
}

export function isAllowedBackupDirectory(rel) {
  if (!isValidRelativePath(rel)) return false;
  return OPTIONAL_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`));
}

/** Resolve a validated relative path under baseDir and prove it did not escape. */
export function safeJoin(baseDir, rel) {
  if (!isValidRelativePath(rel)) {
    throw new Error(`unsafe relative path: ${String(rel)}`);
  }
  const base = resolve(baseDir);
  const target = resolve(base, ...rel.split('/'));
  if (!isInside(target, base)) {
    throw new Error(`path escapes its folder: ${rel}`);
  }
  return target;
}

/**
 * List one optional DATA_DIR subfolder without following links.
 * Missing is normal: a venue that never uploaded a photo has no menu-photos.
 */
export function scanOptionalTree(rootDir, dirName) {
  if (!OPTIONAL_DIRS.includes(dirName)) throw new Error(`not an optional data folder: ${dirName}`);
  const base = join(rootDir, dirName);
  let info;
  try {
    info = lstatSync(base);
  } catch (err) {
    if (err?.code === 'ENOENT') return { present: false, directories: [], files: [] };
    throw err;
  }
  if (info.isSymbolicLink()) throw new Error(`${dirName} is a symbolic link; refusing to follow it`);
  if (!info.isDirectory()) throw new Error(`${dirName} is not a directory`);

  const directories = [dirName];
  const files = [];
  const walk = (absolute, rel) => {
    for (const name of readdirSync(absolute).sort()) {
      const childRel = `${rel}/${name}`;
      if (!isValidRelativePath(childRel)) {
        throw new Error(`unsupported path inside ${dirName}: ${childRel}`);
      }
      const childAbs = join(absolute, name);
      const childInfo = lstatSync(childAbs);
      if (childInfo.isSymbolicLink()) {
        throw new Error(`${childRel} is a symbolic link; refusing to follow it`);
      }
      if (childInfo.isDirectory()) {
        directories.push(childRel);
        walk(childAbs, childRel);
      } else if (childInfo.isFile()) {
        files.push(childRel);
      } else {
        throw new Error(`${childRel} is not a regular file or directory`);
      }
    }
  };
  walk(base, dirName);
  directories.sort();
  files.sort();
  return { present: true, directories, files };
}

/**
 * Copy one optional folder tree from DATA_DIR into an empty backup staging folder.
 * Returns null when the folder does not exist; every copied file is checksummed.
 */
export function copyOptionalTreeToBackup({ sourceDir, destinationDir, dirName }) {
  const scan = scanOptionalTree(sourceDir, dirName);
  if (!scan.present) return null;
  for (const rel of scan.directories) {
    mkdirSync(safeJoin(destinationDir, rel), { recursive: true });
  }
  const files = [];
  for (const rel of scan.files) {
    const from = safeJoin(sourceDir, rel);
    const to = safeJoin(destinationDir, rel);
    const info = lstatSync(from);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`${rel} changed while the backup was running`);
    }
    const size = info.size;
    const expected = sha256File(from);
    copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
    const actual = sha256File(to);
    if (actual !== expected || statSync(to).size !== size) {
      throw new Error(`copy of ${rel} did not match the source`);
    }
    files.push({ path: rel, size, sha256: actual });
  }
  return { directories: scan.directories, files };
}

/** Write the checksum manifest last, refusing to overwrite an existing one. */
export function writeManifest(dir, { directories, files }) {
  const manifest = {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    created_at: new Date().toISOString(),
    directories: [...new Set(directories)].sort(),
    files: [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((entry) => ({ path: entry.path, size: entry.size, sha256: entry.sha256 }))
  };
  writeFileSync(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  return manifest;
}

/** Read and validate backup-manifest.json, or return null for an older backup with none. */
export function readManifest(dir) {
  const file = join(dir, MANIFEST_FILE);
  if (!existsSync(file)) return null;
  const info = lstatSync(file);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`${MANIFEST_FILE} is not a regular file`);
  }
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${MANIFEST_FILE} is not valid JSON: ${err.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${MANIFEST_FILE} is not a JSON object`);
  }
  if (data.format !== MANIFEST_FORMAT) {
    throw new Error(`${MANIFEST_FILE} has an unknown format`);
  }
  if (data.version !== MANIFEST_VERSION) {
    throw new Error(`${MANIFEST_FILE} has an unsupported version: ${String(data.version)}`);
  }
  if (!Array.isArray(data.files) || !Array.isArray(data.directories)) {
    throw new Error(`${MANIFEST_FILE} is missing its files or directories list`);
  }

  const files = [];
  const filePaths = new Set();
  for (const entry of data.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${MANIFEST_FILE} has an invalid file entry`);
    }
    if (!isAllowedBackupFile(entry.path)) {
      throw new Error(`${MANIFEST_FILE} contains an unsafe file path: ${String(entry.path)}`);
    }
    if (filePaths.has(entry.path)) {
      throw new Error(`${MANIFEST_FILE} lists ${entry.path} more than once`);
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`${MANIFEST_FILE} has an invalid size for ${entry.path}`);
    }
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`${MANIFEST_FILE} has an invalid checksum for ${entry.path}`);
    }
    filePaths.add(entry.path);
    files.push({ path: entry.path, size: entry.size, sha256: entry.sha256 });
  }

  const directories = [];
  const directoryPaths = new Set();
  for (const rel of data.directories) {
    if (!isAllowedBackupDirectory(rel)) {
      throw new Error(`${MANIFEST_FILE} contains an unsafe directory path: ${String(rel)}`);
    }
    if (directoryPaths.has(rel)) {
      throw new Error(`${MANIFEST_FILE} lists ${rel} more than once`);
    }
    if (filePaths.has(rel)) {
      throw new Error(`${MANIFEST_FILE} lists ${rel} as both a file and a directory`);
    }
    directoryPaths.add(rel);
    directories.push(rel);
  }

  return {
    format: data.format,
    version: data.version,
    createdAt: typeof data.created_at === 'string' ? data.created_at : null,
    directories: directories.sort(),
    files
  };
}

/**
 * Inspect a backup or restored folder without writing to it.
 *
 * Returns { problems, manifest, manifestPresent, stats }. An older backup with
 * no manifest is still checked structurally and for resolvable photo references;
 * a backup with a manifest is checked file-by-file against its sizes and hashes.
 */
export function inspectBackup(dir, { verifyHashes = true } = {}) {
  const problems = [];
  let manifest = null;
  let manifestPresent = false;
  try {
    manifest = readManifest(dir);
    manifestPresent = manifest !== null;
  } catch (err) {
    manifestPresent = existsSync(join(dir, MANIFEST_FILE));
    problems.push(err.message);
  }

  if (existsSync(join(dir, '.session-secret'))) {
    problems.push('.session-secret is present; a backup must never contain the live session secret');
  }

  const stats = {};
  const trees = {};
  for (const dirName of OPTIONAL_DIRS) {
    try {
      const scan = scanOptionalTree(dir, dirName);
      trees[dirName] = scan;
      stats[dirName] = {
        present: scan.present,
        files: scan.files.length,
        directories: scan.present ? scan.directories.length - 1 : 0
      };
    } catch (err) {
      trees[dirName] = null;
      stats[dirName] = { present: true, files: 0, directories: 0 };
      problems.push(err.message);
    }
  }

  const filePaths = manifest ? new Set(manifest.files.map((entry) => entry.path)) : null;

  /* Top-level files must be regular files, never links, and covered by the manifest. */
  for (const rel of TOP_LEVEL_FILES) {
    const full = join(dir, rel);
    let info;
    try {
      info = lstatSync(full);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      problems.push(`could not read ${rel}: ${err.message}`);
      continue;
    }
    if (info.isSymbolicLink()) {
      problems.push(`${rel} is a symbolic link; refusing to follow it`);
      continue;
    }
    if (!info.isFile()) {
      problems.push(`${rel} is not a regular file`);
      continue;
    }
    if (filePaths && !filePaths.has(rel)) {
      problems.push(`${rel} is present in the backup but not listed in ${MANIFEST_FILE}`);
    }
  }

  if (manifest) {
    if (!filePaths.has('orders.db')) {
      problems.push(`${MANIFEST_FILE} does not list orders.db`);
    }

    for (const rel of manifest.directories) {
      let full;
      try {
        full = safeJoin(dir, rel);
      } catch (err) {
        problems.push(err.message);
        continue;
      }
      try {
        const info = lstatSync(full);
        if (info.isSymbolicLink()) problems.push(`${rel} is a symbolic link`);
        else if (!info.isDirectory()) problems.push(`${rel} is listed as a directory but is not a directory`);
      } catch (err) {
        if (err?.code === 'ENOENT') problems.push(`missing directory listed in ${MANIFEST_FILE}: ${rel}`);
        else problems.push(`could not read ${rel}: ${err.message}`);
      }
    }

    for (const entry of manifest.files) {
      let full;
      try {
        full = safeJoin(dir, entry.path);
      } catch (err) {
        problems.push(err.message);
        continue;
      }
      let info;
      try {
        info = lstatSync(full);
      } catch (err) {
        if (err?.code === 'ENOENT') problems.push(`missing file listed in ${MANIFEST_FILE}: ${entry.path}`);
        else problems.push(`could not read ${entry.path}: ${err.message}`);
        continue;
      }
      if (info.isSymbolicLink()) {
        problems.push(`${entry.path} is a symbolic link`);
        continue;
      }
      if (!info.isFile()) {
        problems.push(`${entry.path} is not a regular file`);
        continue;
      }
      if (info.size !== entry.size) {
        problems.push(`size mismatch for ${entry.path}: expected ${entry.size}, found ${info.size}`);
        continue;
      }
      if (verifyHashes) {
        let actual;
        try {
          actual = sha256File(full);
        } catch (err) {
          problems.push(`could not checksum ${entry.path}: ${err.message}`);
          continue;
        }
        if (actual !== entry.sha256) {
          problems.push(`checksum mismatch for ${entry.path}: expected ${entry.sha256}, found ${actual}`);
        }
      }
    }

    for (const dirName of OPTIONAL_DIRS) {
      const scan = trees[dirName];
      if (!scan) continue;
      const expectedDirs = new Set(
        manifest.directories.filter((rel) => rel === dirName || rel.startsWith(`${dirName}/`))
      );
      const expectedFiles = new Set(
        manifest.files.filter((entry) => entry.path.startsWith(`${dirName}/`)).map((entry) => entry.path)
      );
      if (!scan.present) {
        if (expectedDirs.size || expectedFiles.size) {
          problems.push(`missing optional directory listed in ${MANIFEST_FILE}: ${dirName}`);
        }
        continue;
      }
      for (const rel of scan.directories) {
        if (!expectedDirs.has(rel)) {
          problems.push(`unexpected directory not listed in ${MANIFEST_FILE}: ${rel}`);
        }
      }
      for (const rel of scan.files) {
        if (!expectedFiles.has(rel)) {
          problems.push(`unexpected file not listed in ${MANIFEST_FILE}: ${rel}`);
        }
      }
    }
  }

  /* A menu that points at manager-uploaded photos must have those photos beside it. */
  const menuPath = join(dir, 'menu.json');
  let menuInfo = null;
  try {
    menuInfo = lstatSync(menuPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') problems.push(`could not read menu.json: ${err.message}`);
  }
  if (menuInfo) {
    if (menuInfo.isSymbolicLink()) {
      problems.push('menu.json is a symbolic link');
    } else if (!menuInfo.isFile()) {
      problems.push('menu.json is not a regular file');
    } else {
      let menuData;
      try {
        menuData = JSON.parse(readFileSync(menuPath, 'utf8'));
      } catch (err) {
        problems.push(`menu.json is not valid JSON: ${err.message}`);
      }
      if (menuData !== undefined) {
        const items = Array.isArray(menuData?.items) ? menuData.items : [];
        const seen = new Set();
        for (const item of items) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          for (const key of ['photo', 'image_url']) {
            const value = item[key];
            if (typeof value !== 'string' || !value.startsWith('/menu-photo/')) continue;
            if (seen.has(value)) continue;
            seen.add(value);
            const name = value.slice('/menu-photo/'.length);
            if (
              !name || name === '.' || name === '..' || name.includes('/') ||
              name.includes('\\') || name.includes('\0') || name.includes(':')
            ) {
              problems.push(`menu.json references an invalid menu photo path: ${value}`);
              continue;
            }
            const photosDir = join(dir, 'menu-photos');
            let photosInfo = null;
            try {
              photosInfo = lstatSync(photosDir);
            } catch {
              /* reported below as a missing directory */
            }
            if (!photosInfo || photosInfo.isSymbolicLink() || !photosInfo.isDirectory()) {
              problems.push(`menu.json references ${value} but the backup has no menu-photos directory`);
              continue;
            }
            let photoPath;
            try {
              photoPath = safeJoin(photosDir, name);
            } catch (err) {
              problems.push(err.message);
              continue;
            }
            try {
              const info = lstatSync(photoPath);
              if (info.isSymbolicLink()) {
                problems.push(`menu.json references a symbolic link: menu-photos/${name}`);
              } else if (!info.isFile()) {
                problems.push(`menu.json references a non-file: menu-photos/${name}`);
              }
            } catch (err) {
              if (err?.code === 'ENOENT') {
                problems.push(`menu.json references a missing photo: menu-photos/${name}`);
              } else {
                problems.push(`could not read menu-photos/${name}: ${err.message}`);
              }
            }
          }
        }
      }
    }
  }

  return { problems, manifest, manifestPresent, stats, trees };
}
