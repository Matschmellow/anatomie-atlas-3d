# AnatomieAtlas 3D — Alle Knochen, Muskeln & Nerven lernen

Interaktives, lokal und komplett offline lauffähiges **3D-Anatomie-Lernsystem** mit **1.526 echten medizinischen 3D-Strukturen** (812 eindeutige anatomische Einheiten) aus dem menschlichen Skelett-, Muskel- und Nervensystem.

## Schnellstart (macOS)

1. **Per Doppelklick:** Doppelklicke im Finder einfach auf **`Start_Anatomie_3D.command`**.
2. **Oder im Terminal:**
   ```bash
   cd /Users/AlterMac/.gemini/antigravity/scratch/anatomie-3d-lernsystem
   python3 -m http.server 8042
   ```
   Öffne anschließend **http://localhost:8042** im Browser.

## Funktionen

- **🔬 Modus 1 – 3D-Atlas & Präparation:** Suche auf Deutsch, Latein (*Terminologia Anatomica*) oder Englisch, filtere nach System und Körperregion, lies die deutsche Kurzbeschreibung zu **Ort & Funktion**, lass dir Fachbegriffe vorlesen, blende äußere Muskelschichten mit `Alt + Klick` ab oder schalte den **Röntgen-Fokus** ein.
- **📍 Modus 2 – „Wo liegt …?“ (3D-Orts-Quiz):** Klicke die gesuchte Struktur direkt am 3D-Körper an. Nicht gefragte Systeme werden automatisch als gläserne Röntgen-Orientierung mit Klick-Durchlass dargestellt, sodass auch tiefe Knochen und Nerven mühelos angeklickt werden können.
- **🧠 Modus 3 – „Wie heißt das?“ (Namens-Quiz):** Eine Struktur leuchtet im 3D-Modell auf. Antworte per **Multiple-Choice** (mit räumlich benachbarten Strukturen als Auswahl) oder im **Freitext** (Deutsch oder Latein).
- **🗂️ Modus 4 – 3D-Karteikarten (Spaced Repetition):** Wiederhole Strukturen gezielt nach dem Leitner-/SM-2-System (*3D-Ort → Name* oder *Name → 3D-Ort*). Dein Lernfortschritt wird automatisch im Browser gespeichert und lässt sich als JSON-Datei sichern.

## Quellen & Lizenzen

- 3D-Modelle abgeleitet aus **BodyParts3D** (*The Database Center for Life Science, CC-BY-SA 2.1 Japan*) und **Z-Anatomy** (*The open source atlas of anatomy, CC-BY-SA 4.0*). Vollständige Lizenztexte in `models/License.txt` und `NOTICE`.
