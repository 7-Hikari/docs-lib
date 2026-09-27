const latexSymbols = {
    // Panah
    '\\rightarrow': '→',
    '\\leftarrow': '←',
    '\\uparrow': '↑',
    '\\downarrow': '↓',
    '\\leftrightarrow': '↔',
    '\\Rightarrow': '⇒',
    '\\Leftarrow': '⇐',
    '\\Leftrightarrow': '⇔',
    '\\longrightarrow': '⟶',
    '\\longleftarrow': '⟵',

    // Simbol Matematika / Logika Umum
    '\\approx': '≈',
    '\\ne': '≠',
    '\\leq': '≤',
    '\\geq': '≥',
    '\\times': '×',
    '\\div': '÷',
    '\\pm': '±',
    '\\infty': '∞',
    '\\in': '∈',
    '\\notin': '∉',
    '\\subset': '⊂',
    '\\cup': '∪',
    '\\cap': '∩'
};

function parseLatexSymbols(text) {
    // Mencari pola di dalam tanda dolar, contoh: $\rightarrow$
    parsed = text.replace(/\$([^$]+)\$/g, (match, token) => {
        const trimmed = token.trim();
        // Jika ada di kamus, ubah ke simbol unicode. Jika tidak, biarkan atau hapus dolarnya.
        return latexSymbols[trimmed] || trimmed;
    });
    return parsed;
}
