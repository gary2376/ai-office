import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveSmokePath } from '../src/main/smoke-board';

describe('smoke path guard', () => {
  let fixture: string;
  let outside: string;
  let board: string;
  let profile: string;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'office-smoke-test-'));
    outside = mkdtempSync(join(tmpdir(), 'office-smoke-test-outside-'));
    board = join(fixture, 'board.md');
    profile = join(fixture, 'profile');
    writeFileSync(board, '');
    mkdirSync(profile);
  });

  afterEach(() => {
    rmSync(fixture, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('returns canonical paths of existing files and directories under the dedicated root', () => {
    expect(resolveSmokePath(fixture, board, 'file')).toBe(realpathSync(board));
    expect(resolveSmokePath(fixture, realpathSync(board), 'file')).toBe(realpathSync(board));
    expect(resolveSmokePath(fixture, profile, 'directory')).toBe(realpathSync(profile));
  });

  it('rejects any path outside the dedicated root even when both are under tmpdir', () => {
    const otherBoard = join(outside, 'board.md');
    writeFileSync(otherBoard, '');
    expect(() => resolveSmokePath(fixture, otherBoard, 'file')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(fixture, outside, 'directory')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(tmpdir(), board, 'file')).toThrow('啟動器專用暫存目錄');
  });

  it('rejects symlinks inside the root even when they point to existing entries inside it', () => {
    const linkedFile = join(fixture, 'linked.md');
    const linkedDirectory = join(fixture, 'linked');
    writeFileSync(join(profile, 'nested.md'), '');
    symlinkSync(board, linkedFile, 'file');
    symlinkSync(profile, linkedDirectory, 'dir');
    expect(() => resolveSmokePath(fixture, linkedFile, 'file')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(fixture, linkedDirectory, 'directory')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(fixture, join(linkedDirectory, 'nested.md'), 'file'))
      .toThrow('啟動器專用暫存目錄');
  });

  it('requires an explicit directory and a path matching the expected kind', () => {
    expect(() => resolveSmokePath(undefined, board, 'file')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(fixture, undefined, 'file')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(fixture, profile, 'file')).toThrow('啟動器專用暫存目錄');
    expect(() => resolveSmokePath(fixture, board, 'directory')).toThrow('啟動器專用暫存目錄');
  });
});
