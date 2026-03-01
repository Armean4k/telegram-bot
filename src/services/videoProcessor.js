const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
const fs = require('fs');
const os = require('os');
const path = require('path');

ffmpeg.setFfmpegPath(ffmpegPath);

/**
 * Извлекает N кадров из видеофайла равномерно по всей длительности
 * @param {string} videoPath - путь к видеофайлу
 * @param {number} count - количество кадров (по умолчанию 5)
 * @returns {Promise<string[]>} - массив путей к кадрам
 */
function extractFrames(videoPath, count = 5) {
    const outputDir = path.join(os.tmpdir(), `frames_${Date.now()}`);
    fs.mkdirSync(outputDir, { recursive: true });

    return new Promise((resolve, reject) => {
        ffmpeg(videoPath)
            .on('end', () => {
                const frames = fs.readdirSync(outputDir)
                    .filter(f => f.endsWith('.jpg'))
                    .sort()
                    .map(f => path.join(outputDir, f));
                resolve(frames);
            })
            .on('error', (err) => reject(err))
            .screenshots({
                count,
                folder: outputDir,
                filename: 'frame_%i.jpg',
                size: '640x?'
            });
    });
}

/**
 * Удаляет временные файлы кадров
 */
function cleanupFrames(framePaths) {
    if (!framePaths || framePaths.length === 0) return;
    for (const p of framePaths) {
        try { fs.unlinkSync(p); } catch (_) {}
    }
    try { fs.rmdirSync(path.dirname(framePaths[0])); } catch (_) {}
}

module.exports = { extractFrames, cleanupFrames };
