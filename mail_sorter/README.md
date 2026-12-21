# Mail-Sortierer

Liest mehrere Postfächer (Gmail, GMX, Web.de, T-Online oder eigenes IMAP), sortiert neue Mails mit
Claude nach Kategorie und Wichtigkeit und lernt aus deinem Verhalten. Die Mails erscheinen auf einer
eigenen Seite „Mails“ in der Home-Assistant-Seitenleiste.

## Einrichtung

### 1. Gmail vorbereiten
1. Im Google-Konto unter **Sicherheit** die **Bestätigung in zwei Schritten** einschalten.
2. Unter <https://myaccount.google.com/apppasswords> ein **App-Passwort** erstellen (Name z. B. „Home Assistant“).
3. Das 16-stellige Passwort ohne Leerzeichen in der App als `password` eintragen – nicht dein normales Google-Passwort.

### 2. GMX / Web.de vorbereiten
In den Einstellungen des Postfachs unter **POP3/IMAP Abruf** den Zugriff per IMAP erlauben.
Als Passwort dein normales Postfach-Passwort (bzw. ein App-Passwort, falls du 2-Faktor nutzt).

### 3. Claude-API-Schlüssel
1. Auf <https://platform.claude.com> anmelden und unter **Billing** ein paar Euro Guthaben aufladen.
2. Unter **API Keys** einen Schlüssel erstellen und in der App als `anthropic_api_key` eintragen.
3. Tipp: Unter **Limits** ein Monatslimit setzen (z. B. 5 $).

Die App nutzt **Claude Haiku 5.5**. Bei 2–3 Postfächern sind das meist deutlich unter 1 $ im Monat.
Den aktuellen Verbrauch zeigt die App unter ⚙.

### 4. Konfiguration in Home Assistant
**Einstellungen → Apps → Mail-Sortierer → Konfiguration**

```yaml
accounts:
  - name: Gmail
    provider: gmail
    email: deine.adresse@gmail.com
    password: abcdefghijklmnop
  - name: GMX
    provider: gmx        # gmail | gmx | webde | tonline | custom
    email: du@gmx.de
    password: ...
anthropic_api_key: sk-ant-...
claude_model: claude-haiku-5-5
poll_minutes: 5          # wie oft abgerufen wird
days_back: 30            # wie weit zurück angezeigt wird
paperless_enabled: true
paperless_consume_dir: /share/paperless-ngx/consume
notify_service: mobile_app_iphone_von_miwa
summary_times: "07:00,19:00"   # Zusammenfassung per Push
auto_read:               # Startwert – danach in der App unter ✎ Anpassen einstellbar
  - werbung
  - newsletter
  - system
```

Bei `provider: custom` zusätzlich `imap_host` (und ggf. `imap_port`) angeben.

**Zugangsdaten stehen nur in dieser Konfiguration in Home Assistant, nie im Repository.**

## Was die App lernt

| Signal | Wirkung |
|---|---|
| Du antwortest einem Absender oder schreibst ihm (Gesendet-Ordner) | wird automatisch **wichtiger Kontakt** |
| Du öffnest seine Mails meistens | Mails rutschen nach oben |
| Du liest seine Mails fast nie oder räumst sie ungelesen weg | Mails rutschen nach unten |
| Du änderst die Kategorie einer Mail | gilt ab sofort fest für diesen Absender, Claude bekommt die Korrektur als Beispiel |
| Claude hat einen Absender 3× gleich als Newsletter/Werbung/Versand/Konto eingeordnet | danach ohne KI-Anfrage |

Die Mail-Texte gehen zum Einsortieren an Claude (Anthropic). Mails von Absendern mit gelernter Regel nicht.

## Paperless
Rechnungen mit PDF-Anhang, die **nach der Installation** ankommen, landen automatisch im
Consume-Ordner von Paperless-ngx. Ältere Rechnungen kannst du in der Mail mit **An Paperless** ablegen.

## Bedienung

- **Meine Auswahl:** Startansicht mit nur den Kategorien, die du unter ✎ Anpassen auswählst (plus alle mit ⭐)
- **✎ Anpassen:** Kategorien umbenennen, umfärben, sortieren, anlegen, löschen; pro Kategorie „automatisch gelesen“

- **Schnell-Knöpfe** unter jeder Mail: ⭐ Wichtig (setzt auch den Gmail-Stern), Werbung, Kategorie, Gelesen, Archiv
- **Mehrere auf einmal:** oben ☑ tippen oder eine Mail lange drücken, dann unten die Aktion wählen
- **Rückgängig:** Nach Werbung oder Kategorie erscheint unten kurz „Rückgängig“
- Werbung und Kategorie gelten immer für den **Absender** – künftige Mails landen direkt richtig

## Dashboard-Sensoren

Die App schreibt diese Sensoren bei jedem Abruf nach Home Assistant:

- `sensor.mail_ungelesen` – alle ungelesenen Mails (Attribute: `kategorien`, `mails`)
- `sensor.mail_ungelesen_<konto>` – ungelesene Mails pro Konto
- `sensor.mail_wichtig` – mit ⭐ markierte und wichtige ungelesene Mails (Liste in `mails`)
- `sensor.mail_rechnungen` – neue Rechnungen
- `sensor.mail_naechste_frist` – nächste Frist aus einer Mail

## Geplant
- Aufräum-Modus für alte Postfächer
