const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Загружает конфигурацию из JSON файлов в корне проекта
 */
function loadConfig(fileName) {
    try {
        const filePath = path.join(PROJECT_ROOT, fileName);
        if (!fs.existsSync(filePath)) {
            console.error(`[CONFIG ERROR] Файл ${fileName} не найден!`);
            return null;
        }
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        console.error(`[CONFIG ERROR] Ошибка при чтении ${fileName}:`, error.message);
        return null;
    }
}

module.exports = {
    getModels: () => loadConfig('models.json'),
    getPrompt: () => loadConfig('prompt.json')
};
