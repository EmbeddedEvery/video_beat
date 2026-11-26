/**
 * Electron 官方 postinstall 在含中文路径下可能无法写出 path.txt。
 * 用系统 unzip 解压缓存 zip 并补写 path.txt。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { downloadArtifact } = require('@electron/get')

const root = path.resolve(__dirname, '..')
const electronDir = path.join(root, 'node_modules', 'electron')
const dist = path.join(electronDir, 'dist')
const pathTxt = path.join(electronDir, 'path.txt')
const platformPath = 'Electron.app/Contents/MacOS/Electron'
const bin = path.join(dist, platformPath)

async function main() {
  if (!fs.existsSync(electronDir)) {
    console.error('electron package missing; run npm install first')
    process.exit(1)
  }

  if (fs.existsSync(pathTxt) && fs.existsSync(bin)) {
    console.log('Electron already OK:', bin)
    return
  }

  const { version } = require(path.join(electronDir, 'package.json'))
  console.log('Fixing Electron', version, process.platform, process.arch)

  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    force: false,
    platform: process.platform,
    arch: process.arch,
  })

  const tmp = path.join('/tmp', `electron-extract-${version}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp, { recursive: true })
  execFileSync('unzip', ['-q', zipPath, '-d', tmp], { stdio: 'inherit' })

  fs.rmSync(dist, { recursive: true, force: true })
  fs.renameSync(tmp, dist)
  fs.writeFileSync(pathTxt, platformPath, { encoding: 'utf8' }) // no trailing newline

  if (!fs.existsSync(bin)) {
    throw new Error('Electron binary missing after extract')
  }
  console.log('Fixed:', require(electronDir))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
