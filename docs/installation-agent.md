# Agent installieren

Der Agent läuft als **Rootless-Container** auf jedem Podman-Host, als **normaler Benutzer** (nie root, kein sudo). Voraussetzung: rootless Podman (Quadlet ab 4.4, empfohlen 5.x) mit systemd-Benutzerinstanz. Es gibt zwei Wege, ihn zu starten: **Quadlet** (Dauerbetrieb, empfohlen) und **`podman run`** (zum Ausprobieren).

## 1. Token und Hash im Master erzeugen

Im Master unter *Hosts* → Knopf *Neuen Agent einrichten* (oben rechts) die **Agent-Adresse** (`http://<host-ip>:9126`) und eine eindeutige **Agent-ID** (`A-Z a-z 0-9 . _ -`) eintragen und auf *Erzeugen und Konfiguration anzeigen* klicken.

Der Master erzeugt den Token, speichert ihn verschlüsselt und legt den Host an. Der Agent bekommt nur den **Hash** des Tokens. Der Master zeigt ihn in vier Reitern, jeweils mit Kopieren-Knopf:

- **Komplette Quadlet-Datei** mit eingetragener Agent-ID und eingetragenem Hash (für Weg 3a),
- **Quadlet + Secret**: derselbe Quadlet, aber der Hash liegt als Podman-Secret und nicht in der Datei, dazu der Befehl, der das Secret anlegt (für Weg 3a),
- **podman run**: der fertige Befehl mit Agent-ID, Hash und Port (für Weg 3b),
- **Nur Hash** als Zeile `AGENT_TOKEN_HASH=…` (für eigene Dateien oder Befehle).

Im Master ist danach nichts mehr einzutragen. Der Host erscheint zunächst als *unbekannt* und wird *online*, sobald der Agent läuft. Den Block kannst du jederzeit unter *Hosts* → *Einrichtung* erneut anzeigen lassen; der Token selbst wird nie angezeigt.

## 2. Einmalig auf dem Host vorbereiten

```bash
systemctl --user enable --now podman.socket     # Socket des eigenen Benutzers
sudo loginctl enable-linger $USER               # Dienste laufen ohne Login weiter (einzige Aktion mit erhöhten Rechten)
```

## 3a. Mit Quadlet (Dauerbetrieb)

Die Quadlet-Datei aus dem Master als `~/.config/containers/systemd/podmanmanager-agent.container` speichern. Sie enthält den Hash, deshalb mit `chmod 600` schützen:

```bash
mkdir -p ~/.config/containers/systemd
chmod 600 ~/.config/containers/systemd/podmanmanager-agent.container
systemctl --user daemon-reload
systemctl --user start podmanmanager-agent
```
Quadlet-Units werden nicht mit `enable` aktiviert; `[Install]` wirkt automatisch nach `daemon-reload`.

**Hash als Podman-Secret statt in der Datei:** Reiter *Quadlet + Secret* wählen. Zuerst den angezeigten Befehl einmal auf dem Host ausführen (er legt das Secret `podmanmanager-agent-hash` an, `printf '%s'` statt `echo`, damit kein Zeilenumbruch im Wert landet), dann die Quadlet-Datei speichern. Der Hash steht dann nicht in der Unit-Datei und nicht in `podman inspect`; die Datei braucht kein `chmod 600`. Mehr dazu (gemeinsames Netzwerk, Updates, cgroup v1): [Quadlets](../deployment/quadlet/README.md).

## 3b. Mit `podman run`

Im Master den Reiter *podman run* öffnen, den Befehl kopieren und auf dem Host als Podman-Benutzer ausführen. Er sieht so aus (Agent-ID und Hash trägt der Master ein):

```bash
podman run -d --name podmanmanager-agent --restart=always \
  --hostname "$(hostname)" \
  --user "$(id -u)" --userns=keep-id \
  -p 192.168.1.21:9126:9126 \
  -v "$XDG_RUNTIME_DIR/podman/podman.sock:/run/podman/podman.sock" \
  -e AGENT_ID=host-1 \
  -e AGENT_TOKEN_HASH=<hash aus dem Master> \
  docker.io/petrecalinoiu/podmanmanager-agent:latest
```
- `-p <IP>:9126:9126` veröffentlicht den Port nur auf der Management-Adresse (anpassen; ohne IP lauscht er auf allen Adressen).
- `--hostname` zeigt im Master den Rechnernamen statt der Container-ID.
- `--user "$(id -u)" --userns=keep-id` lässt den Agent mit deiner UID laufen; ohne ist der Socket nicht lesbar (`socketStatus: unreachable`). Der Agent verweigert Root.
- Auf SELinux-Hosts (Fedora/RHEL/Rocky) zusätzlich `--security-opt label=disable`.
- Nach einem **Reboot** startet der Container nur mit Lingering und `systemctl --user enable podman-restart.service`. Für verlässlichen Autostart ist Quadlet besser.

## Konfiguration (Umgebungsvariablen des Containers)

| Variable | Standard | |
|---|---|---|
| `AGENT_ID` | Pflicht | eindeutig, `A-Z a-z 0-9 . _ -` |
| `AGENT_TOKEN_HASH` | Pflicht | SHA-256 des Tokens, kommt vom Master |
| `AGENT_HOST` | `0.0.0.0` | Bind-Adresse |
| `AGENT_PORT` | `9126` | |
| `PODMAN_SOCKET` | `/run/podman/podman.sock` | Pfad im Container |
| `PODMAN_TIMEOUT_MS` | `30000` | Zeitlimit für Aufrufe an Podman (1000 bis 120000 ms) |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `10` / `60000` | Fehlversuche pro IP und Fenster |
| `SYSTEMD_CONTROL` | aus | `true` steuert Quadlet-Container über systemd (Start, Stopp, Neustart, auch gestoppte); braucht den eingebundenen Socket, siehe unten |
| `SYSTEMD_SOCKET` | `/run/systemd-user/private` | Pfad des systemd-Sockets im Container |
| `EXEC_ENABLED` | aus | `true` erlaubt Administratoren des Masters, einzelne Befehle in Containern dieses Hosts auszuführen (siehe [Sicherheit](security.md#befehle-in-containern-ausführen)) |
| `EXEC_ALLOW` | leer | kommagetrennte Liste erlaubter Programme (z. B. `ls,cat,nginx`); leer = alle |

## Prüfen

```bash
podman logs podmanmanager-agent                                    # "agent host-1 vX listening on …"
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.1.21:9126/api/v1/health   # 401 = läuft, Token fehlt
```
Im Master unter *Hosts* auf *Testen* klicken: der Host muss *online* werden. Bei Quadlet zusätzlich `systemctl --user status podmanmanager-agent` und `journalctl --user -u podmanmanager-agent -f`.

## Firewall

Port 9126 nur für die IP des Masters öffnen (Beispiele in [Sicherheit](security.md)). Läuft der Master auf demselben Host, braucht ihr ein gemeinsames Podman-Netzwerk (siehe [Quadlets](../deployment/quadlet/README.md#master-und-agent-auf-demselben-host)).

## Token erneuern

Im Master unter *Hosts* → *Einrichtung* auf *Token erneuern* klicken, den neuen Hash im Agent eintragen (Quadlet-Datei, `-e AGENT_TOKEN_HASH=` oder bei der Secret-Variante: `podman secret rm podmanmanager-agent-hash` und den angezeigten Befehl erneut ausführen) und den Agent neu starten (`systemctl --user restart podmanmanager-agent` bzw. Container neu anlegen). Bis dahin steht der Host auf *offline*.

## Aktualisieren und Entfernen

- **Aktualisieren:** Mit `:latest` neues Image laden und neu starten (`podman pull …:latest` und `systemctl --user restart podmanmanager-agent`), oder als Administrator im Master auf *Aktualisieren* klicken (nur Quadlet mit `Restart=always`).
- **Entfernen:** `systemctl --user stop podmanmanager-agent` und die Datei unter `~/.config/containers/systemd/` löschen, danach `systemctl --user daemon-reload` (bei `podman run`: `podman rm -f podmanmanager-agent`). Danach im Master den Host entfernen.

## Versionen

„Container erstellen“, „Pod erstellen“ und die Konfigurations-Tabs in den Container-Details brauchen einen Agent ab **v0.31.0**; für Podman 5 gilt **v0.31.1** oder neuer (Pod-Namen im Inspect, Meldung bei vergebenem Namen). Für **Befehl ausführen** (`EXEC_ENABLED`) gilt v0.32.0, für den Hinweis beim Speicherlimit (`cgroupVersion` und `rootless` in `GET /health`) v0.32.1 und für das **Löschen** von Containern und Pods (Label `PODMAN_SYSTEMD_UNIT`) v0.32.5 bzw. v0.32.6. Ältere Agents laufen weiter, melden bei diesen Funktionen aber einen Fehler oder zeigen den Knopf bzw. Hinweis nicht. Aktualisieren: im Master unter *Hosts* → *Agent aktualisieren* (oder *Alle veralteten Agents aktualisieren*).

## Quadlet-Container über systemd steuern (optional)

Quadlet startet Container mit `--rm`. Hält ein Container an, ist er verschwunden, und nur die Unit bleibt. Damit der Master solche Container weiter anzeigen und starten, stoppen und neu starten kann, braucht der Agent Zugriff auf den systemd des Benutzers. In der Quadlet-Datei des Agents zwei Zeilen aktivieren (der Einrichtungs-Assistent des Masters liefert sie auskommentiert mit):

```ini
Volume=%t/systemd/private:/run/systemd-user/private
Environment=SYSTEMD_CONTROL=true
```

Danach `systemctl --user daemon-reload && systemctl --user restart podmanmanager-agent`. Der Socket gehört dem Benutzer (`ls -l $XDG_RUNTIME_DIR/systemd/private`, Rocky 9 und 10 geprüft); mit `--userns=keep-id` und `SecurityLabelDisable=true` (steht schon in der Datei) kann der Agent ihn öffnen. Nicht in älteren Agents.
