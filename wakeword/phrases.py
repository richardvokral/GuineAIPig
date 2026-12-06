"""Texty a hlasy pro syntetické vzorky wake-up slova „Ahoj morče“ (docs/DECISIONS.md)."""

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
