# Bosch Local API: Pairing-Befund

Stand: 2026-12-14. Phase 1 Analyse vor den Implementierungsaenderungen.

## Quellen

- Bosch Local API Postman-Anleitung: https://github.com/BoschSmartHome/bosch-shc-api-docs/blob/master/postman/README.md
- Offizielle Postman-Collection: https://github.com/BoschSmartHome/bosch-shc-api-docs/blob/master/postman/Bosch%20Smart%20Home%20Controller.postman_collection.json
- Bosch TLS Host Verification Best Practice: https://github.com/BoschSmartHome/bosch-shc-api-docs/blob/master/best_practice/README.md
- Bosch API Referenz: https://local.apidocs.bosch-smarthome.com/

Die offizielle Collection beschreibt `POST https://<SHC-IP>:8443/smarthome/clients`, den Header `Systempassword` mit Base64-kodiertem Systempasswort sowie ein Client-JSON mit `@type`, `id`, `name`, `primaryRole` und `certificate`. Das Zertifikat ist RSA 2048 und wird PEM-formatiert mit CR-Zeilenumbruechen uebertragen. Bosch dokumentiert 401 fuer ein falsches Systempasswort und 400 fuer ein ungueltiges Zertifikat bzw. ungueltige Parameter. Beim SHC II wird die Fronttaste kurz gedrueckt; beim aelteren SHC wird sie bis zum LED-Blinken gedrueckt. Die Taste ist vor dem Absenden des Requests zu betaetigen.

## Nachgewiesene Implementierungsfehler

| Prioritaet | Betroffene Stelle (Ausgangszeilen) | Fehler, Ursache und Auswirkung | Korrektur |
|---|---|---|---|
| Kritisch | `server/bosch/pairing.js`, `postPair()` und `pair()` (Zeilen 44-63, 107-120) | Der Registrierungsbody sendet `clientId`, `clientKey` und `role`; Bosch erwartet `@type: client`, `id`, `name`, `primaryRole` und `certificate`. Das erforderliche Zertifikat wird nicht gesendet. Der Controller lehnt damit die Registrierung ab. | Request exakt an der offiziellen Collection ausrichten; Zertifikat im dokumentierten Format mitsenden. |
| Kritisch | `server/bosch/pairing.js`, `pair()` (114); `server/bosch/index.js`, `pair()` (84) | 401 wird als falsche Pairing-PIN gemeldet, obwohl Bosch das Systempasswort erwartet. Eine PIN aus der App ist nicht Teil dieses Local-API-Verfahrens. | UI/API-Feld als Systempasswort bezeichnen; 401 nur als falsches Systempasswort abbilden. |
| Hoch | `server/bosch/pairing.js`, `postPair()` (44, 63) | Die Base64-Transformation ist korrekt, aber sie kodiert den als `pin` bezeichneten Wert und transportiert daher fachlich das falsche Geheimnis. | Systempasswort unveraendert UTF-8/Base64 kodieren; keinen Trim auf dem Passwort anwenden. |
| Hoch | `server/bosch/pairing.js`, `generateClientCert()` und Request-Erzeugung (26-38, 44-63) | Der Generator fordert RSA 2048/SHA-256 an, aber sein Zertifikat wird nicht registriert; ausserdem fehlt das von Bosch geforderte CR-formatierte Zertifikatsfeld. Damit ist das erzeugte Zertifikat fuer den Controller nicht nutzbar. | Zertifikat PEM-konform in `certificate` aufnehmen und die gemeinsam mit dem Schluessel erzeugte Identitaet speichern. |
| Hoch | `server/bosch/pairing.js`, `deleteClient()` (81-101); `server/bosch/index.js`, `unpair()` (107-121); `scripts/mock-shc.js` | DELETE `/smarthome/clients/{id}` mit Basic Auth und einem selbst generierten `clientKey` wird von der offiziellen Collection nicht beschrieben; der Mock bestaetigt nur die eigene Annahme. Der Code kann eine nicht belegte Remote-Entkopplung behaupten. | Keine undokumentierte Bosch-Operation als gesichert verwenden. Lokal gespeicherte Identitaet entfernen und fuer die Entfernung des registrierten Clients auf die offizielle App-Verwaltung verweisen. |
| Hoch | `server/bosch/pairing.js`, `postPair()` (57); `server/bosch/shc-client.js`, `_request()` (64) | `rejectUnauthorized: false` deaktiviert Serverzertifikats- und CA-Pruefung. Bosch empfiehlt ausdruecklich CA- und Hostpruefung; eine falsche lokale Gegenstelle koennte sich als Controller ausgeben. | Benoetigt eine aktuelle, von Bosch veroeffentlichte CA-Kette und einen passenden Host-Check. Die derzeit verlinkte Issuing-CA ist seit 2025-08-16 abgelaufen; die vorliegende Kette darf deshalb nicht ungeprueft aktiviert werden. |
| Mittel | `server/bosch/shc-client.js`, `_rpc()`/`startEvents()` (144-158) | Die offizielle Postman-Collection sendet JSON-RPC als Batch-Array und liest Antworten als Array; das Plugin sendet ein einzelnes Objekt und erwartet `result` direkt. Das kann Long-Poll-Subscribe/Events nach dem Pairing verhindern. | Request- und Response-Form an die offizielle Collection anpassen, ohne die HCU-Connect-Seite zu beruehren. |
| Mittel | `server/bosch/shc-client.js`, `_request()` (52-76) | Die offizielle Collection fuehrt `api-version` (aktuell 3.12) bei den API-Aufrufen mit; der Client sendet diesen Header nicht. Aus den hier verifizierten Unterlagen ist nicht belegt, dass er auf jedem SHC zwingend ist. | Header mit der dokumentierten Version senden und gegen simulierte Antworten pruefen; Controller-Versionen bleiben Hardware-Testpunkt. |
| Mittel | `server/bosch/index.js`, `pair()`/`unpair()` (84-121) | Zertifikat und privaten Schluessel speichert der Manager dauerhaft, startet beim Pluginstart automatisch die Verbindung und plant Wiederholungen. Dateien werden aber ohne explizite restriktive Modi geschrieben. | Schluesseldatei mit restriktiven Dateirechten anlegen; bestehende `/data`-Kopplungen bei Updates unveraendert weiterverwenden. |
| Mittel | `server/webui/server.js`, `GET /settings` (88) | Die Route serialisiert den gesamten Store, einschliesslich `webuiPin`. Bosch-Systempasswort und privater Bosch-Schluessel werden aktuell nicht dort gespeichert; dennoch werden gespeicherte Zugangsdaten an die WebUI/API ausgegeben. | Secrets aus der Settings-Antwort entfernen. |
| Mittel | `server/bosch/index.js`, `pair()` (84-106); `server/webui/server.js`, `/bosch/pair` (124-134) | Ein fehlgeschlagener Verbindungsaufbau nach erfolgreicher Registrierung wird nur geloggt; die API antwortet weiterhin mit Erfolg und einem getrennten Status. Netzwerk-, TLS- und HTTP-Ursachen werden nicht klar unterschieden. | Registrierungserfolg und anschliessenden Verbindungsstatus separat melden; 400/401 nur gemaess Bosch-Quelle konkretisieren, nicht dokumentierte Statuscodes generisch behandeln. |

## Dokumentations- und UI-Fehler

| Prioritaet | Betroffene Stelle (Ausgangszeilen) | Fehler und Auswirkung | Korrektur |
|---|---|---|---|
| Hoch | `README.md`, Bosch-Kopplung und FAQ (43, 72-74, 145-146) | Erfindet einen Pfad in der Companion App und beschreibt eine Bosch-Pairing-PIN. Anwender findet den Wert nicht und gibt falsche Zugangsdaten ein. | Auf Controller-Systempasswort umstellen; keine App-Menues fuer Pairing nennen. |
| Hoch | `webui-src/src/Dashboard.jsx`, PairingCard (6, 17, 61-70) | Feld, Anweisung und Fehlerzustand heissen Pairing-PIN; die Tastensequenz steht nach dem Request statt davor. | IP und Systempasswort erfassen, SHC-II-Kurzdruck vor dem Absenden erklaeren und danach Registrierung/Verbindung melden. |
| Hoch | `webui-src/src/Anleitung.jsx`, Voraussetzungen, Einrichtung, PIN und Fehlerhilfe (82, 99-107, 319-320, 339-340) | Wiederholt die falsche Companion-App-PIN und ein nicht belegtes Zwei-Minuten-Fenster. Dadurch wird auch die separate WebUI-/Alarmanlagen-PIN unnoetig mit Bosch-Pairing vermischt. | Pairing-Text berichtigen, Netzwerkhinweise aufnehmen, die WebUI-PIN zum Unscharfschalten ausdruecklich beibehalten. |
| Mittel | `docs/ENTWICKLUNG.md`, Mock-Anleitung | Mock und Smoke-Test verwenden ebenfalls den Begriff PIN und spiegeln den nicht offiziellen Request nach. Das kann lokale Tests erfolgreich erscheinen lassen, obwohl reale Hardware scheitert. | Mock- und Testvertrag auf offizielles Format aktualisieren; Mock-Zugangsdaten als Testpasswort benennen. |

## Status je Prueffrage

- IP/Ports: 8443 fuer Client-Registrierung, 8444 fuer authentifizierte API und 8446 fuer Public Information stimmen mit der offiziellen Postman-Umgebung ueberein. Eine lokale Controller-IP ist die erwartete Host-Angabe.
- Netzwerk: LAN und WLAN koennen gemeinsam funktionieren, sofern Routing und gegenseitige Erreichbarkeit zwischen Plugin/HCU und SHC gegeben sind. Gastnetz und Client-Isolation koennen dies verhindern; Portfreigaben ins Internet sind fuer die lokale API nicht erforderlich.
- Registrierung/Passwort/Zertifikat/Clientfelder: aktueller Code weicht wie oben aufgefuehrt vom offiziellen Vertrag ab; erfolgreicher Hardware-Pairing-Ablauf ist damit nicht belegt.
- Speicherung/Neustart/Update: Runtime-Code speichert Client-Zertifikat und Schluessel getrennt von `config.json`, verbindet bei Start erneut und verwendet den persistenten Datapfad. Erhalt auf der Ziel-HCU nach einem konkreten Plugin-Update ist noch nicht praktisch verifiziert.
- Entkopplung: die lokale Loeschung ist implementiert, der Remote-DELETE-Aufruf ist mangels offizieller Referenz nicht belegt.
- Statuscodes: nur 400 (Zertifikat/Parameter ungueltig) und 401 (Systempasswort falsch) sind in der Bosch-Registrierungsanleitung konkret zugeordnet. 403, 404, 409 oder Timeout werden nicht ohne weitere offizielle Aussage einer Ursache zugewiesen.
- Geheimnisse: Pairing-Passwort wird nicht absichtlich geloggt oder gespeichert; private Schluessel werden nicht in Statusantworten ausgegeben. Settings leaken derzeit jedoch die separate `webuiPin`. Die TLS-Verbindung akzeptiert aktuell beliebige Serverzertifikate.

## Noch mit SHC/SHC II zu verifizieren

Es steht keine Bosch-Hardware zur Verfuegung. Daher sind erfolgreiches Pairing am SHC II, das genaue Firmwareverhalten, das Freigabezeitfenster, Controller-Antworten bei fehlender physischer Freigabe bzw. doppelter Client-ID, reale CA-Ketten auf SHC/SHC II sowie Inventory und Reconnect nach echtem Controller-Neustart nicht durch die lokale Mock-Testsuite nachweisbar. Mock-Tests sind Protokoll-/Integrationssimulationen, keine Hardwaretests.

## TLS-CA-Status

Boschs Best-Practice-Seite empfiehlt die Productive Root CA und Issuing CA als
Trust Chain. Die offizielle Datei `Smart Home Controller Issuing CA.pem` gibt
als Ablaufdatum den 16.08.2025 an. Zum Berichtsdatum 14.12.2026 ist diese
Issuing-CA abgelaufen. Ohne eine aktuelle, von Bosch bereitgestellte CA-Kette
waere ein Wechsel auf strikte Zertifikatspruefung nicht als kompatibel mit
aktuellen SHC/SHC-II-Zertifikaten belegbar. Die Implementierung akzeptiert
deshalb weiterhin nicht verifizierte Serverzertifikate; das ist ein offenes
Sicherheitsrisiko und kein als geloest deklarierter Punkt.
