const { createWorker } = require('tesseract.js');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Распознаёт текст на изображении.
 * @param {Buffer} imageBuffer — буфер изображения
 * @param {string} lang — язык интерфейса ('ru' | 'ro')
 * @returns {Promise<string>} — распознанный текст
 */
async function recognizeText(imageBuffer, lang = 'ru') {
    const tessLang = lang === 'ro' ? 'ron+eng' : 'rus+eng';
    const tmpPath = path.join(os.tmpdir(), `ocr_${Date.now()}.jpg`);

    try {
        fs.writeFileSync(tmpPath, imageBuffer);
        const worker = await createWorker(tessLang);
        const { data: { text } } = await worker.recognize(tmpPath);
        await worker.terminate();
        return text.trim();
    } finally {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
}

module.exports = { recognizeText };
