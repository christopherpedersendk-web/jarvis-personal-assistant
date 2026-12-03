#!/usr/bin/env bash
# Rebuild with Node, npm, GNU tar and gzip on Linux. The runtime lockfile
# installs npm's published dependencies individually so the tar override applies.
set -euo pipefail
destination=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
npm pack npm@12.2.3 --ignore-scripts --silent
node --input-type=module <<'JS'
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const digest = createHash('sha512').update(readFileSync('npm-12.2.3.tgz')).digest('base64');
if (digest !== 'ovmNRRe76Jvcp1E6iOePQ6H9Zr4XMOrqgfaeGNhtRvP3XSl2Lo/a9C1N5/jRlLLrsqCem/omgGdZHpZ5a6yn1Q==') throw Error('Upstream archive integrity mismatch');
JS
tar xzf npm-12.2.3.tgz
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
const manifest = JSON.parse(readFileSync('package/package.json'));
delete manifest.bundleDependencies;
manifest.dependencies.tar = '8.0.5';
writeFileSync('package/package.json', JSON.stringify(manifest,null,2)+'\n');
JS
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --exclude=package/node_modules -czf npm-12.2.3-unbundled.tgz package
mv npm-12.2.3-unbundled.tgz "$destination/"
