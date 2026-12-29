const { spawn } = require('node:child_process')
const path = require('node:path')
function launch() {
  const worker = spawn(process.execPath, ['--no-warnings', path.join(__dirname, 'worker.cjs'), '--watch'], {
    windowsHide: true, stdio: 'ignore',
  })
  worker.on('error', () => {})
  worker.once('close', code => { if (code !== 0) setTimeout(launch, 60000) })
}
launch()
