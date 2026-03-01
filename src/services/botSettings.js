const fs = require('fs');
const path = require('path');

const SETTINGS_FILE = path.join(__dirname, '../data/botSettings.json');

function loadSettings() {
    try {
        if (!fs.existsSync(SETTINGS_FILE)) return { adminLogsEnabled: true, botEnabled: true };
        return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    } catch (_) {
        return { adminLogsEnabled: true, botEnabled: true };
    }
}

function saveSettings(settings) {
    const dir = path.dirname(SETTINGS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
}

function isAdminLogsEnabled() {
    return loadSettings().adminLogsEnabled !== false;
}

function setAdminLogsEnabled(enabled) {
    const settings = loadSettings();
    settings.adminLogsEnabled = enabled;
    saveSettings(settings);
}

function isBotEnabled() {
    return loadSettings().botEnabled !== false;
}

function setBotEnabled(enabled) {
    const settings = loadSettings();
    settings.botEnabled = enabled;
    saveSettings(settings);
}

module.exports = { isAdminLogsEnabled, setAdminLogsEnabled, isBotEnabled, setBotEnabled };
