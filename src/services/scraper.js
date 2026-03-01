const axios = require('axios');
const cheerio = require('cheerio');

/**
 * Извлекает основной текст со страницы по ссылке.
 */
async function fetchPageText(url) {
    console.log(`\n[WEB] Загрузка страницы: ${url}`);
    try {
        const { data } = await axios.get(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
            },
            timeout: 10000
        });
        const $ = cheerio.load(data);

        // Удаляем лишние элементы
        $('script, style, nav, header, footer, iframe').remove();

        // Попробуем достать текст из article или основного тела
        let text = $('article').text() || $('main').text() || $('body').text();

        // Очистка текста от лишних пробелов
        const cleanText = text.replace(/\s+/g, ' ').trim().slice(0, 5000);
        console.log(`[WEB] Извлечено символов: ${cleanText.length}`);
        return cleanText;
    } catch (error) {
        console.error(`[WEB ERROR] Ошибка при загрузке ${url}:`, error.message);
        return null;
    }
}

module.exports = { fetchPageText };
