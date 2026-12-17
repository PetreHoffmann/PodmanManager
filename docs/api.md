# Agent-API

Basis: `http://<agent>:9126/api/v1`. **Alle** Endpunkte (auch `health`) verlangen `Authorization: Bearer <token>`. Der Token gehört nie in die URL.

Antwortformat:
```json
{ "ok": true,  "data": { } }
{ "ok": false, "error": { "code": "CONTAINER_NOT_FOUND", "message": "Container not found" } }
```
Container-IDs: Hex, 12–64 Zeichen (`^[a-f0-9]{12,64}$`), sonst `400 INVALID_ID`. Request-Bodys werden ignoriert (max. 1 KB), außer bei den Anlege-Routen (`POST /containers`, `POST /pods`, `POST /images/pull`: JSON, max. 64 KiB; `POST /kube/play`: JSON, max. 300 KiB).

## Endpunkte
| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/health` | Agent-/Podman-Status; zusätzlich `execEnabled`, `cgroupVersion` (`v1`/`v2`) und `rootless` (aus `podman info`, 10 Minuten zwischengespeichert; fehlt, wenn die Abfrage scheitert) |
| GET | `/containers` | alle Container (laufend und gestoppt) |
| POST | `/containers` | Container anlegen und starten (JSON, siehe unten) |
| GET | `/containers/:id` | Details (inkl. `systemdUnit`: Label `PODMAN_SYSTEMD_UNIT`, `null` = nicht von systemd verwaltet) |
| DELETE | `/containers/:id` | gestoppten Container löschen, der nicht von systemd/Quadlet verwaltet wird (siehe unten) |
| GET | `/quadlet` | Quadlet-Container-Units (nur mit `SYSTEMD_CONTROL`, sonst `403 SYSTEMD_DISABLED`): `unit`, `name`, `activeState`, `subState`, `description` |
| POST | `/quadlet/:unit/start`, `/stop`, `/restart` | eine Quadlet-Container-Unit über systemd steuern (siehe unten) |
| GET | `/containers/:id/config` | Einstellungen des Containers in der Form des Erstellen-Formulars (siehe unten) |
| POST | `/containers/:id/start` | starten |
| POST | `/containers/:id/stop` | stoppen (Timeout fest 10 s) |
| POST | `/containers/:id/restart` | neustarten (Timeout fest 10 s) |
| GET | `/containers/:id/logs?tail=<n>` | letzte `n` Log-Zeilen (1–500, Standard 150), nur lesend |
| GET | `/images` | alle Images: `id`, `tags`, `size`, `createdAt`, `containers` (nutzende Container), `dangling`, `protected` |
| DELETE | `/images/:id[?tag=<repo:tag>]` | Image löschen; mit `tag` nur dieses Tag entfernen, wenn das Image weitere Tags hat. 409 `IMAGE_IN_USE` (Container nutzen es), 409 `IMAGE_PROTECTED` (Image des Agents bzw. der `UPDATE_UNIT`), 404 `IMAGE_NOT_FOUND`; nie mit Force |
| POST | `/images/prune` | ungenutzte Images ohne Tag entfernen: `{removed, reclaimed}` |
| GET | `/pods` | alle Pods mit ihren Containern; `systemdUnit` (Label `PODMAN_SYSTEMD_UNIT` des Pods oder eines seiner Container, `null` = nicht von systemd verwaltet) |
| POST | `/pods` | leeren Pod anlegen (JSON, siehe unten) |
| POST | `/images/pull` | Image laden (`{reference}`, wartet bis zu 300 s) |
| GET | `/pods/:id` | ein Pod (ID wie bei Containern, auch Kurzform) |
| GET | `/pods/:id/logs?tail=<n>` | letzte `n` Log-Zeilen aller Container des Pods, nach Zeit gemischt (1–500, Standard 150), nur lesend |
| POST | `/pods/:id/start` | alle Container des Pods starten |
| POST | `/pods/:id/stop` | Pod stoppen (Timeout fest 10 s) |
| POST | `/pods/:id/restart` | Pod neustarten |
| DELETE | `/pods/:id` | gestoppten Pod samt Infra-Container und allen Containern löschen, wenn er nicht von systemd/Quadlet verwaltet wird (siehe unten) |
| GET | `/volumes` | alle Volumes: `name`, `driver`, `createdAt`, `size` (Byte, `null` wenn nicht rechtzeitig ermittelt), `unused`, `anonymous` |
| DELETE | `/volumes/:name` | Volume löschen (nicht, wenn ein Container es nutzt: `409 VOLUME_IN_USE`) |
| GET | `/networks` | alle Netzwerke: `name`, `id`, `driver`, `subnets`, `internal`, `dnsEnabled`, `ipv6`, `containers` (angeschlossene laufende), `protected` |
| DELETE | `/networks/:name` | Netzwerk löschen (das Standardnetzwerk `podman` ist geschützt: `409 NETWORK_PROTECTED`; genutzte: `409 NETWORK_IN_USE`) |
| GET | `/stats` | Auslastung (CPU, RAM, Netzwerk, Platte) der laufenden Container; auf Hosts ohne cgroup v2 `STATS_UNAVAILABLE` |
| GET | `/system/storage` | vom Podman-Speicher belegter Platz (Images, Container, Volumes), 60 s im Agent zwischengespeichert |
| GET / POST | `/system/update` | Selbst-Update: GET liefert `{possible, reason?, image, tag, state}`, POST (202) zieht das eigene Image neu und beendet den Prozess, damit systemd den Container aus dem neuen Image neu erstellt; 409 `UPDATE_NOT_POSSIBLE` mit Grund (`pinned_tag`, `not_systemd`, `no_container`, `inspect_failed`) |
| GET / POST | `/system/update-peer` | nur mit `UPDATE_UNIT`: Update des Containers dieser Quadlet-Unit (Master): zieht dessen Image neu und stoppt ihn, systemd erstellt ihn aus dem neuen Image neu; Antworten wie `/system/update` (ohne `UPDATE_UNIT` 404) |
| GET | `/agent/logs?tail=<n>` | letzte `n` eigene Log-Zeilen des Agents (1–500, Standard 150), nur lesend |

Andere Pfade → `404`, falsche Methode → `405`.

### `GET /health`
```json
{ "ok": true, "data": {
  "agentId": "host-1", "agentVersion": "0.1.0", "hostname": "srv1",
  "podmanVersion": "5.2.0", "podmanApiVersion": "5.2.0",
  "socketStatus": "ok", "apiStatus": "ok", "agentStatus": "ok" } }
```
`socketStatus`: `ok | missing | unreachable` · `apiStatus`: `ok | error | unknown` · `agentStatus`: `ok | degraded`. Bei Podman-Problemen bleibt der HTTP-Status 200, `agentStatus` ist `degraded` und `error` enthält Code und Meldung.

### Container-Objekt
```json
{ "id": "<64 hex>", "name": "web", "image": "docker.io/library/nginx:latest",
  "state": "running", "status": "Up 2 hours",
  "createdAt": "2025-01-01T10:00:00.000Z", "startedAt": "2025-01-02T10:00:00.000Z" }
```
`startedAt` ist `null`, wenn der Container nie gestartet wurde.

### Aktionen
Antwort: `{ "action": "stop", "changed": true, "container": { … } }`. `changed: false`, wenn Podman 304 liefert (bereits im Zielzustand). `container` ist der Zustand **nach** der Aktion.

### `GET /agent/logs?tail=150`
Eigene Logzeilen des Agents aus einem Ringpuffer im Speicher (max. 500 Zeilen, nach Neustart leer). Antwort:
`{"ok":true,"data":{"lines":[{"ts":"2026-11-10T21:13:11.000Z","level":"info|warn|error","text":"…"}]}}`.
Fehlgeschlagene Podman-Aufrufe stehen mit Anfrage (ohne Query), Podman-HTTP-Status und Podman-Meldung darin, z. B. `podman error PODMAN_API_ERROR on GET /api/v1/system/storage (Podman HTTP 500): …`. Tokens/Secrets werden vor dem Speichern maskiert (`***`), Steuerzeichen entfernt, Zeilen auf 1000 Zeichen begrenzt. `tail` ungültig → 400 `INVALID_PARAM`.

### `GET /system/storage`
Belegter Platz im Podman-Speicher des Agent-Benutzers (`podman system df`), in Bytes: `{"ok":true,"data":{"images":{"count","unused","size","reclaimable"},"containers":{"count","running","size","reclaimable"},"volumes":{"count","size","reclaimable"},"total","measuredAt"}}`. `images.size` zählt gemeinsame Layer einmal (wie `podman system df`), `containers.size` ist die Summe der beschreibbaren Schichten (`RWSize`), `volumes.size` die Volume-Größen; `total` ist die Summe. `reclaimable` ist bei Images der nur von **unbenutzten** Images belegte Teil (entspricht etwa dem, was `podman image prune -a` freigibt; `podman system df` zeigt bei Images einen höheren Wert), bei Containern die Schicht gestoppter Container, bei Volumes `ReclaimableSize`. `system df` kann bei vielen Images langsam sein: der Agent erlaubt der Abfrage 30 s, merkt sich das Ergebnis 60 Sekunden und lässt gleichzeitige Aufrufe eine Abfrage teilen. Fehler werden nicht zwischengespeichert. Das Dateisystem des Hosts (frei/gesamt) liefert Podman nicht und wird nicht angezeigt.

### Pods
`GET /pods` → `[{"id","name","status","createdAt","containers":[{"id","name","state","infra"}]}]`. `status` ist kleingeschrieben (`running`, `degraded`, `exited`, `stopped`, `created`, `paused`), `infra` markiert den Infra-Container. Aktionen liefern `{action, changed, pod}`; `changed=false` bei Podman-`304` (Zustand schon erreicht). Unbekannter Pod → `404 POD_NOT_FOUND`; Fehler beim Start einzelner Container (`Errs`) kommen als Podman-Fehler (409/502) mit den Meldungen. Container-Einträge enthalten zusätzlich `podId`/`podName`.

### `GET /pods/:id/logs?tail=150`
Podman hat keine Pod-Logs-Route (`podman pod logs` mischt im Client); der Agent liest deshalb die Logs jedes Containers des Pods (Infra-Container ausgenommen, höchstens 50 Container) mit `tail=n` und mischt sie nach Zeitstempel (stabil; Zeilen ohne Zeitstempel bleiben hinter ihrer Vorgängerzeile). Antwort: `{"ok":true,"data":{"tail":150,"lines":[{"ts","stream","text","container"}],"skipped":["name",…]}}`. `container` ist der Containername; `skipped` listet Container, deren Logs nicht lesbar sind (z. B. Log-Treiber `none`). Sind alle unlesbar, kommt der Podman-Fehler (502). Format und Bereinigung der Zeilen wie bei Container-Logs; `tail` ungültig → 400 `INVALID_PARAM`, unbekannter Pod → 404 `POD_NOT_FOUND`.

### `GET /containers/:id/logs?tail=150`
```json
{ "ok": true, "data": { "tail": 150, "lines": [
  { "ts": "2026-11-10T21:13:11Z", "stream": "stdout", "text": "line 300" },
  { "ts": "2026-11-10T21:13:12Z", "stream": "stderr", "text": "to stderr" } ] } }
```
`ts` ist `null`, wenn die Zeile keinen Zeitstempel hat. `stream` ist `stdout` oder `stderr`. Der Text hat keine ANSI-/Steuerzeichen, Zeilen sind auf 2000 Zeichen gekürzt (`…`), die Gesamtantwort auf 4 MB begrenzt (sonst `LOGS_TOO_LARGE`). Ungültiges `tail` (nicht 1–500) → `400 INVALID_PARAM`.

## Fehlercodes
| HTTP | Code | Bedeutung |
|---|---|---|
| 400 | `INVALID_ID` | ungültige Container-ID |
| 401 | `UNAUTHORIZED` | Token fehlt/falsch |
| 404 | `CONTAINER_NOT_FOUND`, `NOT_FOUND` | Container bzw. Pfad unbekannt |
| 405 | `METHOD_NOT_ALLOWED` | |
| 409 | `PODMAN_API_ERROR` | Podman meldet Konflikt |
| 400 | `INVALID_PARAM` | ungültiger Query-Parameter (z. B. `tail`) |
| 413 | `BODY_TOO_LARGE` | |
| 429 | `RATE_LIMITED` | zu viele Fehlversuche von dieser IP |
| 502 | `PODMAN_API_ERROR` | Podman-Fehler (Meldung weitergereicht, max. 300 Zeichen) |
| 502 | `LOGS_TOO_LARGE` | Log-Ausgabe größer als 4 MB |
| 503 | `SOCKET_MISSING`, `SOCKET_UNREACHABLE` | Podman-Socket fehlt/nicht erreichbar |
| 504 | `PODMAN_TIMEOUT` | Podman antwortet nicht |
| 500 | `INTERNAL` | |

## Container anlegen

`POST /api/v1/images/pull` mit `{"reference":"docker.io/library/nginx:latest"}` lädt ein Image (wartet bis zu 300 s) → `{"id"}`.

`POST /api/v1/containers` (JSON, max. 64 KiB) legt einen Container an und startet ihn → `201 {"id","name","warnings"}`. Felder: `name`, `image` (Pflicht), `ports` (`[{host,container,protocol}]`), `env` (`[{key,value}]`), `volumes` (`[{name,path,readOnly}]`, nur benannte Volumes), `network`, `restart` (`no|always|unless-stopped|on-failure`), `memoryMb`, `command` (Liste). Unbekannte Felder und alles, was privilegierte Rechte, Host-Pfade, Capabilities oder Host-Namespaces bedeutet, werden mit `400` abgelehnt. Name bereits vergeben → `409 NAME_IN_USE`. Scheitert der Start, wird der angelegte Container wieder entfernt. Der Container wird nicht von systemd verwaltet.

## Pod anlegen

`POST /api/v1/pods` (JSON, max. 64 KiB) legt einen leeren Pod an (er wird nicht gestartet) → `201 {"id","name"}`. Felder: `name` (Pflicht), `ports` (`[{host,container,protocol}]`, am Pod veröffentlicht), `network` (benanntes Netzwerk), `hostname`. Unbekannte Felder, Host-Netzwerk und Host-Namespaces werden mit `400` abgelehnt, ein vorhandener Name mit `409 NAME_IN_USE`.

Beim Anlegen eines Containers (`POST /api/v1/containers`) tritt das optionale Feld `pod` (Name eines vorhandenen Pods) dem Pod bei; dann sind `ports` und `network` am Container nicht erlaubt, der Pod bestimmt sie.

## Container-Konfiguration (lesend)

`GET /api/v1/containers/<id>/config` → die Einstellungen eines Containers in der Form des Erstellen-Formulars: `name`, `image`, `ports`, `env`, `volumes` (nur benannte), `network`, `pod`, `restart`, `memoryMb`, `command`, dazu `bindMounts` (nur die Anzahl, keine Pfade). Einstellungen, die nur vom Image stammen (Umgebung, Standardbefehl), und von Podman selbst gesetzte Variablen (`container`, `HOSTNAME`, `HOME`, `TERM`, Proxy-Variablen) werden weggelassen. Capabilities, Healthchecks, Entrypoint und weitere Optionen sind nicht enthalten.

## Befehl ausführen (nur mit `EXEC_ENABLED`)

`POST /api/v1/containers/<id>/exec` mit `{"cmd":["ls","-l","/data"],"timeoutSec":15}` führt einen Befehl im laufenden Container aus → `200 {"exitCode","stdout","stderr","truncated","timedOut"}`. `cmd` ist eine Liste von 1 bis 20 Argumenten (kein Shell-String, je höchstens 1024 Zeichen), `timeoutSec` 1 bis 60 (Standard 15). Es gibt kein stdin und kein TTY. Die Ausgabe ist auf 64 KiB je Strom begrenzt (`truncated`); am Zeitlimit wird die Verbindung zu Podman geschlossen, `timedOut` ist dann `true` und `exitCode` `null`. Ohne `EXEC_ENABLED` am Agent antwortet die Route `403 EXEC_DISABLED`; steht das Programm nicht in `EXEC_ALLOW`, `403 EXEC_NOT_ALLOWED`; ein gestoppter Container ergibt `400`. `GET /health` meldet `execEnabled`.

## Container löschen

`DELETE /api/v1/containers/<id>` entfernt einen Container → `200 {"id","name","image"}`. Der Agent prüft selbst und lehnt mit `409` ab: Container mit dem Label `PODMAN_SYSTEMD_UNIT` (`MANAGED_BY_SYSTEMD`: ihn verwaltet systemd/Quadlet, die Unit ist zu entfernen), laufende Container (`CONTAINER_RUNNING`) und den Infra-Container eines Pods (`CONTAINER_PROTECTED`). Podman wird ohne `force` und ohne `v` aufgerufen (Volumes bleiben erhalten). `GET /containers` und `GET /containers/:id` liefern `systemdUnit` und `infra`; ältere Agents liefern das Feld nicht (der Master zeigt dann keinen Löschen-Knopf).

## Pod löschen

`POST /api/v1/kube/play` (JSON `{"yaml": "..."}`, Text max. 128 KiB) legt Pods aus Kubernetes-YAML an und startet sie (wie `podman kube play`) → `201 {"pods":[{"id","name","containers"}]}`. Der Agent liest den Text mit einem eigenen Parser, prüft **jedes Feld** gegen eine Allowlist und gibt an Podman nur ein **bereinigtes JSON-Dokument** weiter, nie den Originaltext. Erlaubt: `kind: Pod` und `Deployment` (insgesamt bis zu 5 Pods), mehrere Dokumente mit `---`, Container mit `image`, `command`, `args`, `env` (nur Textwerte), `ports`, `volumeMounts`, `resources` (`memory`, `cpu`), `securityContext` (nur `capabilities.drop`, `runAsUser`, `runAsGroup`, `runAsNonRoot`, `readOnlyRootFilesystem`, `allowPrivilegeEscalation`, `privileged: false`), Volumes nur als `persistentVolumeClaim` (benanntes Volume) oder `emptyDir`. Abgelehnt mit `400 INVALID_PARAM` und einer Meldung mit Feldpfad: `hostNetwork`/`hostPID`/`hostIPC`, `privileged: true`, `hostPath`, hinzugefügte Capabilities, `valueFrom` (Secrets, ConfigMaps), Annotations, `initContainers`, andere Kinds, unbekannte Felder, YAML-Anker, Aliase und Tags. Ein vorhandener Pod gleichen Namens wird nie ersetzt (`409 NAME_IN_USE`). Schlägt Podman auf halbem Weg fehl, entfernt der Agent die in diesem Aufruf angelegten Pods wieder.

`DELETE /api/v1/pods/<id>` entfernt einen Pod → `200 {"id","name","containers":[...]}` (die Namen der mitgelöschten Container ohne den Infra-Container). Der Agent entfernt den Pod, seinen **Infra-Container und alle Container im Pod** (wie `podman pod rm`), ohne `force`, Volumes bleiben erhalten. Er lehnt mit `409` ab: Pod oder einer seiner Container trägt das Label `PODMAN_SYSTEMD_UNIT` (`MANAGED_BY_SYSTEMD`) und der Pod läuft oder läuft teilweise (`POD_RUNNING`). Unbekannter Pod → `404 POD_NOT_FOUND`. Leere Pods lassen sich löschen.

## Quadlet-Container über systemd

Quadlet startet Container mit `--rm`: ein gestoppter Container verschwindet aus Podman, nur seine Unit bleibt. Mit `SYSTEMD_CONTROL=true` (und dem eingebundenen Socket des User-systemd, siehe [Agent-Installation](installation-agent.md)) steuert der Agent solche Container über die Unit.

`GET /api/v1/quadlet` listet die Units, die aus einer `.container`-Datei erzeugt wurden (`SourcePath` endet auf `.container`; Units aus `.network`, `.volume`, `.pod` usw. und die Unit des Agents selbst fehlen). `POST /api/v1/quadlet/<unit>/start|stop|restart` (zum Beispiel `cockpit.service`) ruft `StartUnit`, `StopUnit` oder `RestartUnit` auf, wartet bis systemd keinen Job für die Unit mehr hat (höchstens 60 s) und liefert `{action, unit, activeState, changed}`. Arbeitet systemd nach 60 s noch (ein langsamer Stopp oder Start), ist das kein Fehler: Die Antwort enthält dann `pending: true` und den Zwischenzustand (zum Beispiel `deactivating`). Der Agent schreibt in sein Log, wie lange systemd gebraucht hat (`quadlet <unit> stop: queued after … ms`, `finished after … ms, state …`). Fehler: `403 SYSTEMD_DISABLED` (aus), `503 SYSTEMD_UNAVAILABLE` (Socket nicht erreichbar), `404 UNIT_NOT_FOUND`, `409 UNIT_PROTECTED` (Unit des Agents oder des Masters, den er aktualisiert), `409 UNIT_FAILED` (Unit erreicht den erwarteten Zustand nicht), `504` (Zeitlimit). `GET /health` meldet `systemdControl`.

Ist `SYSTEMD_CONTROL` an, gehen auch `POST /containers/:id/start|stop|restart` eines Containers mit dem Label `PODMAN_SYSTEMD_UNIT` an die Unit (statt an Podman); die Unit des Agents selbst bleibt davon ausgenommen. Ohne `SYSTEMD_CONTROL` gilt das bisherige Verhalten; ein gestoppter `--rm`-Container gilt dabei als Ergebnis (`exited`), nicht mehr als Fehler.
