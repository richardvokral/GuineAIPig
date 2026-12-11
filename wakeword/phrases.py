"""Texty a hlasy pro syntetické vzorky wake-up slov „Ahoj morče“ a „Ahoj“ (docs/DECISIONS.md)."""

WAKE_WORD = "Ahoj morče"

# Varianty zápisu mění intonaci syntézy (otázka, zvolání, pauza po „Ahoj“).
POSITIVE_TEXTS = [
    "Ahoj morče",
    "Ahoj morče!",
    "Ahoj, morče.",
    "Ahoj morče?",
    "Ahoj, morče!",
]

# Podobně znějící věty, které wake-up slovo spustit nesmí. Pozdravy morčete jiným slovem
# („Čau morče“) tu záměrně nejsou: nemají spouštět, ale ani je model nemá trestat.
ADVERSARIAL_TEXTS = [
    "Ahoj",
    "Ahoj mami",
    "Ahoj tati",
    "Ahoj babi",
    "Ahoj dědo",
    "Ahoj Marku",
    "Ahoj Martino",
    "Ahoj Moniko",
    "Ahoj Míšo",
    "Ahoj Marto",
    "Ahoj Mojmíre",
    "Ahoj Monty",
    "Ahoj moře",
    "Ahoj Morava",
    "Ahoj mořská víla",
    "Ahoj kočičko",
    "Ahoj pejsku",
    "Ahoj medvídku",
    "Ahoj všichni",
    "Ahoj, jak se máš?",
    "Ahoj, můžeš mi pomoct?",
    "No ahoj",
    "Dobrý den",
    "Morče",
    "To je moje morče",
    "Malé morče spí",
    "Morčata jedí mrkev",
    "Kde je morče?",
    "Hořčice",
    "Mohl bych dostat čaj?",
    "Ahoj, mohla bys",
    "Je tam moc lidí",
    "Ach jo, moc",
    "Ahoj, mor",
]

# Záložní wake-up slovo „Ahoj“ (samostatný model). Spouští ho záměrně každé „Ahoj …“
# („Ahoj mami“), proto jsou podobné věty jiné: slova podobná zvukem, ne pozdravy s „Ahoj“.
AHOJ_POSITIVE_TEXTS = [
    "Ahoj",
    "Ahoj!",
    "Ahoj.",
    "Ahoj?",
    "Ahoj, ahoj!",
]

AHOJ_ADVERSARIAL_TEXTS = [
    "Aha",
    "Ahá",
    "Ach jo",
    "Ano",
    "A co?",
    "A hop",
    "A hraj",
    "A dej",
    "A hoří",
    "A hodně",
    "Na hoře",
    "Hoj",
    "Hej",
    "Haló",
    "Čau",
    "Nazdar",
    "Dobrý den",
    "Pokoj",
    "Nápoj",
    "Náboj",
    "Postoj",
    "Výboj",
    "Souboj",
    "Stroj",
    "Olej",
    "Moje",
    "Tvoje",
    "Dvoje",
    "Okoun",
    "Morče",
    "To je moje morče",
    "Kde je morče?",
    "Mohl bych dostat čaj?",
    "Je tam moc lidí",
]

# Sady vět podle wake-up slova (`generate_samples.py --word`).
WORDS = {
    "ahoj_morce": (POSITIVE_TEXTS, ADVERSARIAL_TEXTS),
    "ahoj": (AHOJ_POSITIVE_TEXTS, AHOJ_ADVERSARIAL_TEXTS),
}

# OpenAI gpt-4o-mini-tts. Tři hlasy jsou jen pro test (jiní „mluvčí“ než v tréninku).
OPENAI_TRAIN_VOICES = [
    "alloy",
    "ash",
    "coral",
    "echo",
    "fable",
    "nova",
    "onyx",
    "sage",
    "shimmer",
    "verse",
]
OPENAI_TEST_VOICES = ["ballad", "cedar", "marin"]

OPENAI_INSTRUCTIONS = [
    "Speak Czech. An excited small child greeting a pet guinea pig.",
    "Speak Czech. A calm adult, speaking quietly.",
    "Speak Czech. Whisper.",
    "Speak Czech. Call out loudly from across the room.",
    "Speak Czech. Fast and casual.",
    "Speak Czech. Slowly and very clearly.",
    "Speak Czech. A sleepy young child.",
    "Speak Czech. A warm, gentle grandmother.",
    "Speak Czech. Questioning tone, as if checking whether the guinea pig is awake.",
    "Speak Czech. Playful sing-song tone.",
    "Speak Czech with a slight Slovak accent.",
    "Speak Czech. A bored teenager.",
]
