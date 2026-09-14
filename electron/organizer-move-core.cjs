const fs = require('node:fs')

const transientMoveError = error => ['EBUSY', 'EACCES', 'EPERM'].includes(error?.code)
async function retryOrganizerMove(move, sourcePath, destinationPath, options = {}) {
  const delays = options.retryDelays || [80, 180, 360, 720, 1200]
  const wait = options.delay || (ms => new Promise(resolve => setTimeout(resolve, ms)))
  for (let attempt = 0; ; attempt++) {
    try { return await move(sourcePath, destinationPath, options) }
    catch (error) {
      if (!transientMoveError(error) || attempt >= delays.length || !fs.existsSync(sourcePath)) throw error
      await wait(delays[attempt])
    }
  }
}

function organizerReleaseError(error) {
  return transientMoveError(error)
    ? '文件或文件夹正在被其他程序使用，或 Windows 拒绝移动。请关闭打开此文件夹的资源管理器窗口，以及其中的文档、终端后重试；文件仍保留在收纳目录。'
    : error?.message || '文件未能移出收纳盒。'
}
module.exports = { retryOrganizerMove, organizerReleaseError }
