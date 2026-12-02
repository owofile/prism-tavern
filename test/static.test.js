// 静态路径解析（DOC-17）：/art/* → world-assets，其余 → public，越界 403。
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStaticPath } from '../server/app.js';

test('根路径映射到 public/index.html', () => {
  const r = resolveStaticPath('/');
  assert.ok(r.filePath.endsWith('public\\index.html') || r.filePath.endsWith('public/index.html'));
  assert.equal(r.forbidden, undefined);
});

test('public 静态资源留在 public 内', () => {
  const r = resolveStaticPath('/app.js');
  assert.ok(r.filePath.endsWith('app.js'));
  assert.equal(r.forbidden, undefined);
});

test('/art/* 映射到 world-assets 子路径', () => {
  const r = resolveStaticPath('/art/abyss/characters/char-01-riko.png');
  assert.ok(r.filePath.endsWith('world-assets\\abyss\\characters\\char-01-riko.png') || r.filePath.endsWith('world-assets/abyss/characters/char-01-riko.png'));
  assert.equal(r.forbidden, undefined);
});

test('/art/ 不带子路径：解析到 world-assets 根目录（非文件，404 由调用方处理）', () => {
  const r = resolveStaticPath('/art/');
  assert.ok(r.filePath.endsWith('world-assets'));
  assert.equal(r.forbidden, undefined);
});

test('越界逃逸（..）返回 forbidden', () => {
  assert.equal(resolveStaticPath('/art/../../etc/passwd').forbidden, true);
  assert.equal(resolveStaticPath('/../../windows/system32').forbidden, true);
  // decode 由调用方 serveStatic 完成；这里模拟已 decode 的路径。
  assert.equal(resolveStaticPath(decodeURIComponent('/art/..%2f..%2fsecret')).forbidden, true);
});
