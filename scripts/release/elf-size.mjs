// Prints the size of the ELF runtime at the front of an AppImage: the
// squashfs filesystem starts right after its section header table.
import { openSync, readSync } from 'node:fs';

const fd = openSync(process.argv[2], 'r');
const header = Buffer.alloc(64);
readSync(fd, header, 0, 64, 0);
if (header.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file');
if (header[4] !== 2 || header[5] !== 1) throw new Error('expected a 64-bit little-endian ELF');
const shoff = header.readBigUInt64LE(0x28);
const shentsize = BigInt(header.readUInt16LE(0x3a));
const shnum = BigInt(header.readUInt16LE(0x3c));
console.log(String(shoff + shentsize * shnum));
