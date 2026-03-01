/**
 * Форматирует ответ от AI для Telegram с использованием HTML
 */
function formatResponse(text) {
    if (!text) return '❌ Нет данных для отображения.';

    // Превращаем текст в HTML-безопасный
    let safeResult = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    // Добавляем красивое выделение для заголовков и разметки
    safeResult = safeResult
        .replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>') // Блоки кода
        .replace(/(1\. REZUMAT|2\. FAPTE CHEIE|3\. MANIPULĂRI|4\. VERDICT FINAL|5\. SCOR|ВЕРДИКТ|ДОСТОВЕРНОСТЬ|КРАТКИЙ АНАЛИЗ|ПРОВЕРЕННЫЕ ФАКТЫ|СТАТИСТИКА|МАНИПУЛЯЦИИ):?/gi, '<b><u>$1</u></b>:') // Подчеркивание ключевых слов
        .replace(/\*\*(.*?)\*\*/g, '<b>$1</b>') // Жирный
        .replace(/\*(.*?)\*/g, '<i>$1</i>')     // Курсив
        .replace(/`(.*?)`/g, '<code>$1</code>'); // Инлайн код

    // Избавляемся от лишних пустых строк (больше двух подряд)
    safeResult = safeResult.replace(/\n{3,}/g, '\n\n');

    // Ограничиваем длину (4096 - запас на заголовок и футер, оставляем 3800)
    if (safeResult.length > 3800) {
        safeResult = safeResult.slice(0, 3800) + '\n\n... <b>[✂️ Обрезано из-за лимита Telegram]</b>';
    }

    const header = `🛡 <b>РЕЗУЛЬТАТ АНАЛИЗА</b>\n` +
        `━━━━━━━━━━━━━━━━━━\n\n`;

    const footer = `\n\n━━━━━━━━━━━━━━━━━━\n` +
        `<i>🔍 Проверено AI MakerCheck</i>`;

    return header + safeResult + footer;
}

module.exports = { formatResponse };
