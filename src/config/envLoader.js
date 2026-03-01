const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Читает .env файл и возвращает массив всех найденных ключей OPENROUTER_API_KEY
 * @returns {string[]} Массив ключей API
 */
function getApiKeys() {
    try {
        const envPath = path.join(PROJECT_ROOT, '.env');
        if (!fs.existsSync(envPath)) {
            // Если файла нет, возвращаем переменную окружения (если есть) или пустой массив
            return process.env.OPENROUTER_API_KEY ? [process.env.OPENROUTER_API_KEY] : [];
        }

        const content = fs.readFileSync(envPath, 'utf8');
        const lines = content.split('\n');
        
        const keys = lines
            .map(line => line.trim())
            .filter(line => line.startsWith('OPENROUTER_API_KEY='))
            .map(line => {
                // Обрабатываем возможность комментариев в строке после ключа (хотя в .env это обычно не валидно без кавычек, но на всякий случай)
                // Но лучше просто взять остаток строки
                const parts = line.split('=');
                parts.shift(); // remove variable name
                return parts.join('=').trim(); 
            })
            .filter(key => key.length > 0);

        // Если в файле ключей нет, но есть в process.env (например, переданный извне), добавляем его
        if (keys.length === 0 && process.env.OPENROUTER_API_KEY) {
            keys.push(process.env.OPENROUTER_API_KEY);
        }

        // Убираем дубликаты
        return [...new Set(keys)];
    } catch (error) {
        console.error('[ENV LOADING ERROR] Ошибка при чтении ключей:', error.message);
        return process.env.OPENROUTER_API_KEY ? [process.env.OPENROUTER_API_KEY] : [];
    }
}

module.exports = { getApiKeys };
