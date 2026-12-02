# Android: REWE mit Termux und Codex nutzen

Der stdio-Server kann direkt in Termux laufen. Eine Browser-Extension übernimmt die REWE-Anfragen in einem angemeldeten Tab auf demselben Android-Gerät:

```text
Codex in Termux ← stdio → Node.js-Server auf Android
                              ↕ WebSocket (127.0.0.1)
                    Browser-Extension → REWE-Tab
```

Dafür sind weder Docker noch Playwright, ein Linux-Desktop, Termux:X11 oder ein weiterer Computer nötig. Die Browser-Extension wird unverändert verwendet. Diese Anleitung funktioniert unabhängig von den erweiterten Produktdetails in anderen Änderungen am Server.

## Voraussetzungen

- Termux mit funktionierendem `node`, `npm` und `git`.
- Eine bereits funktionierende Codex-CLI in Termux (`codex --version`). Die Einrichtung einer zur jeweiligen Android-/Termux-Version passenden Codex-Installation ist nicht Teil dieser Anleitung.
- Ein Android-Browser mit Unterstützung für entpackte Chrome-Extensions und deren Manifest-V3-APIs. Ein Beispiel ist [Yandex Browser im Google Play Store](https://play.google.com/store/apps/details?id=com.yandex.browser). Die Unterstützung kann sich zwischen Browser-Versionen unterscheiden.
- Ein REWE-Konto und ein im Browser gewählter Markt bzw. Lieferbereich.

Die Google-Play-Ausgabe von Termux verwendet eigene Paketquellen. Falls `pkg install chromium` dort kein Paket findet, ist das für diesen Weg kein Hindernis: Der Browser wird als Android-App installiert. Ein Wechsel der Termux-Paketquellen ist nicht erforderlich.

## 1. Repository herunterladen

In Termux, zum Beispiel im privaten Home-Verzeichnis:

```bash
git clone https://github.com/julianullrich99/rewe-mcp.git "$HOME/rewe-mcp"
export REWE_REPO="$HOME/rewe-mcp"
```

Bei einem vorhandenen Checkout `REWE_REPO` stattdessen auf dessen absoluten Pfad setzen. Für Änderungen aus einem Fork dessen Clone-URL verwenden.

## 2. Einen lokalen stdio-Laufzeitordner vorbereiten

`server/package.json` enthält Playwright für den Docker-/Browser-Backend-Betrieb. Der stdio-Server mit Extension benötigt es nicht. Statt `npm install` im unveränderten Server-Ordner auszuführen, wird eine lokale Kopie mit den benötigten Node-Abhängigkeiten angelegt:

```bash
export REWE_RUNTIME="$HOME/.local/share/rewe-mcp-stdio"
mkdir -p "$REWE_RUNTIME"

node --input-type=module <<'JS'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const source = join(process.env.REWE_REPO, 'server');
const target = process.env.REWE_RUNTIME;
const upstream = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const dependencies = { ...upstream.dependencies };
delete dependencies.playwright;

writeFileSync(join(target, 'package.json'), JSON.stringify({
  name: 'rewe-mcp-stdio-local',
  version: '1.0.0',
  private: true,
  type: 'module',
  dependencies,
}, null, 2) + '\n');

for (const name of ['server.js', 'lib.js', 'shop.js', 'product-details.js']) {
  const file = join(source, name);
  if (existsSync(file)) copyFileSync(file, join(target, name));
}
JS

(cd "$REWE_RUNTIME" && npm install --ignore-scripts --no-audit --no-fund)
```

Der optionale Kopierschritt für `product-details.js` unterstützt auch Versionen mit diesem zusätzlichen Modul. Nach einem Repository-Update die Kopier- und Installationsschritte wiederholen; die Laufzeitkopie aktualisiert sich nicht automatisch. Die Abhängigkeiten und das lokale Lockfile liegen ausschließlich im Laufzeitordner.

## 3. Extension im Android-Browser laden

Yandex beschreibt das Laden entpackter Extensions in seiner [Android-Dokumentation](https://yandex.com/support/browser-mobile-android-phone/en/personal-settings/extensions):

1. `browser://extensions` öffnen.
2. **Developer mode / Entwicklermodus** aktivieren.
3. **Upload unpacked extension** wählen und die `manifest.json` im `extension/`-Ordner auswählen.

Wenn der Android-Dateidialog nicht auf Termux-private Dateien zugreifen kann, die Extension zunächst ins freigegebene Dateisystem kopieren:

```bash
termux-setup-storage
mkdir -p "$HOME/storage/shared/Download/rewe-mcp-extension"
cp -R "$REWE_REPO/extension/." "$HOME/storage/shared/Download/rewe-mcp-extension/"
```

Die Android-Abfrage für den Speicherzugriff bestätigen. Danach im Dateidialog `Download/rewe-mcp-extension/manifest.json` auswählen. Die Kopie enthält nur den Extension-Code, keine REWE-Anmeldedaten. Nach Extension-Updates die Dateien erneut kopieren und die Extension neu laden.

In den **Einstellungen der Extension** eintragen:

- Server-Adresse: `http://127.0.0.1:47823`
- Passwort: leer, sofern für den stdio-Server kein `REWE_MCP_PASSWORD` gesetzt wurde.

Der stdio-Server bindet die Extension-Brücke ausschließlich an `127.0.0.1`. Es wird kein HTTP-MCP-Endpunkt veröffentlicht. Nicht auf eine öffentliche Adresse umstellen. Die Extension zeigt zunächst „Nicht verbunden“, solange Codex den Server noch nicht gestartet hat.

## 4. Bei REWE anmelden

Im selben Browser `https://www.rewe.de/shop/` öffnen, bei REWE anmelden und den gewünschten Markt bzw. Lieferbereich wählen. Gegebenenfalls E-Mail-Code oder Browser-Prüfung selbst bestätigen. Den Shop-Tab geöffnet lassen.

Die Anmeldung bleibt im Browser; sie wird nicht durch ein Passwort in der Codex-Konfiguration ersetzt.

## 5. MCP in Codex registrieren

Die [offizielle Codex-MCP-Dokumentation](https://developers.openai.com/codex/mcp) beschreibt stdio-Server und die Konfiguration. In Termux:

```bash
codex mcp add rewe -- node "$REWE_RUNTIME/server.js"
codex mcp list
```

Ist bereits ein Server namens `rewe` eingerichtet, zuerst dessen Konfiguration prüfen und aktualisieren, statt einen zweiten Server auf demselben Port zu starten. Codex anschließend neu starten. Als erste Prüfung nur lesen lassen, zum Beispiel:

> Zeige meinen aktuellen REWE-Warenkorb. Ändere noch nichts.

Such-, Produktdetail- und Warenkorb-Tools werden über MCP bereitgestellt. Der Server hat keine Tools zum Bestellen oder Bezahlen. Tool-Freigaben werden weiterhin durch die eigene Codex-Konfiguration gesteuert; diese Anleitung schaltet keine automatischen Freigaben ein.

## Betrieb und Fehlersuche

- **„Extension ist nicht verbunden“:** Browser und Shop-Tab geöffnet halten. Server-Adresse und Extension-Status prüfen; nach dem Start kann die Verbindung bis zu 30 Sekunden dauern. Die Shop-Seite nach dem Installieren/Neuladen der Extension ebenfalls neu laden.
- **Keine Preise oder kein Warenkorb:** Anmeldung und gewählten Markt/Lieferbereich im Browser prüfen. Eine Verbindung zur Extension allein bestätigt noch keine REWE-Anmeldung.
- **Port 47823 belegt:** Nur eine Codex-/REWE-Serverinstanz gleichzeitig betreiben. Ein zweiter Server kann die bereits bestehende Brücke nicht übernehmen.
- **Android beendet Hintergrundprozesse:** Termux und den Browser während des Einkaufs laufen lassen. Bei Bedarf Akkuoptimierung für beide Apps anpassen oder den geteilten Bildschirm verwenden.
- **Extension wird abgelehnt:** Prüfen, ob die Browser-Version entpackte Manifest-V3-Extensions und die verwendeten Chrome-APIs unterstützt. Diese Funktionen sind nicht bei jedem Android-Browser vorhanden.
- **Unklare Antwort nach einer Warenkorbänderung:** Den Warenkorb lesen, bevor eine Addition wiederholt wird. Eine wiederholte Addition kann die Menge erneut erhöhen.

Die Kombination Android-Browser/Extension/Termux wurde vom Anwender als funktionierend gemeldet. Die Befehle zur Laufzeitvorbereitung wurden separat geprüft; eine vollständige Neuinstallation auf unterschiedlichen Android-Geräten ist damit nicht zugesichert.
