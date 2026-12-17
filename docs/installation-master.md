# Master installieren

Voraussetzungen: Linux, Node.js ≥ 24 (wegen `node:sqlite`; beim Start erscheint eine harmlose Warnung „SQLite is an experimental feature"), npm, root für systemd.

## Build
```bash
sudo mkdir -p /opt/podmanmanager && sudo chown "$USER" /opt/podmanmanager
git clone <repo> /opt/podmanmanager && cd /opt/podmanmanager
npm ci
MASTER_SECRET_KEY=build-only npm run build -w apps/master
```

## Konfiguration
Vorlage: `deployment/master/master.env.example`.

| Variable | Standard | Bedeutung |
|---|---|---|
| `MASTER_HOST` | `0.0.0.0` | Bind-Adresse |
| `MASTER_PORT` | `8080` | HTTP-Port |
| `DATABASE_URL` | `file:./data/master.db` | SQLite-Datei (PostgreSQL wird nicht unterstützt) |
| `MASTER_SECRET_KEY` | **Pflicht** | 32 Byte (base64 oder 64 Hex), verschlüsselt die Agent-Tokens. `openssl rand -base64 32` |
| `HEARTBEAT_INTERVAL` | `30` | Sekunden (5–3600) |
| `AGENT_TIMEOUT` | `5` | Sekunden (1–60) |
| `HEARTBEAT_FAILURES` | `3` | Fehlschläge bis `offline` |
| `UPDATE_CHECK` | `on` | `off` schaltet die Update-Prüfung im *About*-Dialog ab (siehe unten) |
| `UPDATE_CHECK_REPO` | `petrecalinoiu/podmanmanager-master` | Repository, in dem nach neueren Versionen gesucht wird (nur für eigene Forks oder einen abweichenden Pfad im eigenen Registry nötig; mehrteilige Pfade nur mit `UPDATE_CHECK_REGISTRY`) |
| `UPDATE_CHECK_REGISTRY` | leer (Docker Hub) | eigener Registry statt Docker Hub, z. B. `nexus.firma.de` oder `nexus.firma.de:8443` (siehe unten) |
| `APP_VERSION` | aus dem Image | wird beim Image-Build aus dem Git-Tag gesetzt; ohne Angabe gilt die Version aus `package.json` |

**`MASTER_SECRET_KEY` sichern.** Geht er verloren, sind die gespeicherten Agent-Tokens unlesbar und Agents müssen neu registriert werden. Er darf nicht ins Git.

## Als systemd-Dienst
```bash
sudo useradd --system --home /var/lib/podmanmanager --shell /usr/sbin/nologin podmanmanager
sudo install -d -m 750 -o root -g podmanmanager /etc/podmanmanager
sudo install -m 640 -g podmanmanager deployment/master/master.env.example /etc/podmanmanager/master.env
sudoedit /etc/podmanmanager/master.env        # MASTER_SECRET_KEY setzen
sudo chown -R root:podmanmanager /opt/podmanmanager && sudo chmod -R g+rX /opt/podmanmanager
sudo cp deployment/master/podmanmanager-master.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now podmanmanager-master
journalctl -u podmanmanager-master -f
```
Der Dienst benötigt keinen Podman-Zugriff. Die Datenbank (`/var/lib/podmanmanager/master.db`) wird beim ersten Start automatisch angelegt (Schema wird per `CREATE TABLE IF NOT EXISTS` initialisiert).

## Als Podman-Quadlet (Container, rootless)
Beispiel-Units und Anleitung (Secret für `MASTER_SECRET_KEY`, Volume, Start ohne Login) liegen in [`deployment/quadlet/`](../deployment/quadlet/README.md).

## Manueller Start
`deployment/master/start.sh [env-datei]` (oder Variablen setzen). Ändere den Port über `MASTER_PORT`.

## Lokale Benutzer (optional)

Für kleine Umgebungen und Testlabore legt der lokale `admin` unter *Einstellungen → Benutzer* weitere Benutzer an (in der SQLite-Datenbank, Passwort als scrypt-Hash, mindestens 10 Zeichen). Die Rechte folgen den Agent-Gruppen: Mitglieder einer Gruppe sehen deren Agents, **Administratoren** sehen alle Agents und haben alle Einstellungen (wie LDAP-/SSO-Administratoren). Gruppen ohne AD-/SAML-Zuordnung sind erlaubt und dienen nur lokalen Benutzern. Die Zuordnung steht beim Benutzer.

Ein Benutzer ohne Gruppe (und kein Administrator) wird mit Hinweis abgewiesen. Optional muss ein Benutzer bei der nächsten Anmeldung ein neues Passwort wählen. Deaktivieren, Löschen, Passwort- oder Rechteänderung beenden laufende Sitzungen sofort. Der Name `admin` ist reserviert; ein lokaler Benutzer gleichen Namens wie ein LDAP-Konto hat Vorrang (keine Weiterleitung an LDAP). Fehlversuche stehen mit Benutzername im Log, unbekannte Namen nie.

## Eigener Host ohne separaten Agent (optional)

Der Master kann den Podman-Socket seines eigenen Hosts direkt nutzen; ein Agent-Container auf diesem Host ist dann überflüssig (spart Ressourcen). Aktivierung über die Umgebungsvariable `LOCAL_PODMAN_SOCKET` (Pfad des Sockets im Master-Prozess, Standard: aus). Beim Start entsteht der Host „lokal (dieser Master)“ mit dem echten Hostnamen; er lässt sich deaktivieren, aber nicht entfernen. Der Master aktualisiert sich selbst im Prozess (Button in „Über“; braucht festen Tag `:latest` und systemd `Restart=always`, kein `UPDATE_UNIT`).

Quadlet: im Master die auskommentierten Zeilen `Wants=podman.socket` und `After=podman.socket` (im Abschnitt `[Unit]`) sowie `Volume=%t/podman/podman.sock:…`, `Environment=LOCAL_PODMAN_SOCKET=…`, `UserNS=keep-id:uid=1000,gid=1000` und (SELinux) `SecurityLabelDisable=true` aktivieren. **Der Podman-Socket muss laufen:** `systemctl --user enable --now podman.socket` (einmalig; ohne ihn scheitert der Start mit `statfs /run/user/<UID>/podman/podman.sock: no such file or directory`, Exit-Code 125). Ohne Quadlet: `-v $XDG_RUNTIME_DIR/podman/podman.sock:/run/podman/podman.sock --userns=keep-id:uid=1000,gid=1000 -e LOCAL_PODMAN_SOCKET=/run/podman/podman.sock`. Wichtig: nicht `--userns=keep-id --user $(id -u)` wie beim Agent verwenden. Der Master-Container schreibt in `/data`, das dem Benutzer `node` (UID 1000) gehört; mit einer anderen UID startet er nicht (`unable to open database file`). `keep-id:uid=1000,gid=1000` bildet Ihren Host-Benutzer auf diese UID ab, sodass Socket und `/data` zugänglich sind. Geprüft mit Podman 5.8.2 (rootless, Image im Container gebaut und gestartet); ältere Podman-Versionen unterstützen die Optionen `uid`/`gid` von `keep-id` eventuell nicht.

Für den lokalen Host gelten die Agent-Einstellungen aus der Umgebung des Masters: `EXEC_ENABLED=true` schaltet „Befehl ausführen“ für diesen Host ein (Standard: aus), `EXEC_ALLOW` begrenzt die Programme (siehe [Sicherheit](security.md#befehle-in-containern-ausführen)).

**Typische Fehler beim Start mit lokalem Host (Rocky/RHEL mit SELinux, rootless Podman)**

| Meldung | Ursache und Lösung |
|---|---|
| `statfs /run/user/<UID>/podman/podman.sock: no such file or directory` (Exit-Code 125) | `podman.socket` des Benutzers läuft nicht: `systemctl --user enable --now podman.socket`, im Quadlet `Wants=podman.socket` und `After=podman.socket`. Für einen Start nach dem Neustart ohne Anmeldung zusätzlich `loginctl enable-linger <benutzer>`. |
| `Cannot access socket (EACCES)` / `Permission denied` auf `/run/podman/podman.sock` | `UserNS=keep-id:uid=1000,gid=1000` und `SecurityLabelDisable=true` fehlen oder greifen nicht. Prüfen: `podman inspect podmanmanager-master --format '{{.HostConfig.SecurityOpt}}'` zeigt `[label=disable]`, und `podman exec podmanmanager-master ls -ln /run/podman/podman.sock` zeigt den Socket mit Besitzer `1000`. |
| `attempt to write a readonly database` oder `EACCES … /data/backups/…` | Das Datenvolumen wurde schon einmal **ohne** `keep-id` benutzt; seine Dateien gehören dann einer anderen Benutzer-ID. Dem echten Benutzer geben (in `podman unshare` ist die ID 0 der eigene Benutzer, der mit `keep-id` im Container zu `node` wird): `systemctl --user stop podmanmanager-master`, dann `podman unshare chown -R 0:0 "$(podman volume inspect systemd-podmanmanager-data --format '{{.Mountpoint}}')"` (Namen mit `podman volume ls` prüfen), dann wieder starten. Nicht `chown 1000:1000` verwenden: das setzt die Dateien auf eine Fremd-ID. |

**Migration:** Den bisherigen Agent-Eintrag dieses Hosts unter *Hosts* entfernen und den Agent-Container stoppen (`systemctl --user disable --now podmanmanager-agent`). Weitere Hosts brauchen weiterhin einen Agent.

## Hinter einem Reverse-Proxy
TLS, eigene Domain und Zugriffsschutz lassen sich einem Reverse-Proxy (nginx, Apache, Traefik, Caddy, HAProxy) überlassen; der Master selbst bleibt HTTP. Der Proxy muss den **ursprünglichen Host** weiterreichen, sonst lehnt der CSRF-Schutz von Next.js jede Formular-Aktion (Anmelden, Hosts, Container) ab: die Seite zeigt „Application error“ und das Master-Log meldet `x-forwarded-host header … does not match origin header … Invalid Server Actions request`.

**Richtig konfigurieren** (bevorzugt):
```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;                 # bei Port ≠ 80/443 in der öffentlichen URL: $http_host
    proxy_set_header X-Forwarded-Host $host;     # dito
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```
Apache: `ProxyPreserveHost On` und `RequestHeader set X-Forwarded-Proto "https"`. HAProxy: `http-request set-header X-Forwarded-Host %[req.hdr(Host)]`. Traefik und Caddy reichen den Host standardmäßig durch.

**Wenn sich der Proxy nicht ändern lässt:** die öffentliche Adresse(n) im Master freigeben, zur Laufzeit per Umgebungsvariable (kein neuer Build nötig, auch im Docker-Image):

| Variable | Beispiel | |
|---|---|---|
| `ALLOWED_ORIGINS` | `master.example.com,pm.example.org:8443,*.corp.example.com` | Kommagetrennt: Host (mit Port, wenn nicht 80/443) wie im Browser, `*.domain` für Subdomains; `https://master.example.com` ist ebenfalls erlaubt (das Schema wird ignoriert) |

Nur die gelisteten Hosts werden akzeptiert; für alle anderen bleibt der CSRF-Schutz aktiv. Nach dem Ändern den Master neu starten.

### Fehlersuche hinter einem Reverse-Proxy

Der Master spricht auf Port 8080 **nur HTTP** (kein TLS). Das Ziel im Proxy muss deshalb `http://…:8080/` heißen; die Verschlüsselung (https) endet am Proxy.

**Woran erkenne ich das Problem?**

| Was du siehst | Wahrscheinliche Ursache |
|---|---|
| Der Proxy zeigt „502 Proxy Error – Error reading from remote server“, und der Master ist direkt über `http://<host>:8080` erreichbar | [Ursache 1](#ursache-1-der-proxy-spricht-den-master-per-https-an) |
| Es klappt **manchmal**, manchmal nicht: Die Seite lädt, aber „Application error: a client-side exception has occurred“, Anmelden tut nichts, der Knopf „Mit Passkey anmelden“ fehlt oder erscheint nur bei jedem zweiten Neuladen; in der Browser-Konsole stehen `502`-Zeilen bei `/_next/static/…` | [Ursache 2](#ursache-2-localhost-wird-zu-ipv6-aufgelöst-pasta-setzt-die-verbindung-zurück) |

#### Ursache 1: Der Proxy spricht den Master per https an

- **Erkennen:** `https://<host>:8080` im Browser zeigt `ERR_SSL_PROTOCOL_ERROR`, `http://<host>:8080` funktioniert.
- **Lösung:** Im Proxy `http://` statt `https://` eintragen und kein `SSLProxyEngine On` setzen.

#### Ursache 2: `localhost` wird zu IPv6 aufgelöst, `pasta` setzt die Verbindung zurück

Zeigt der Proxy auf `localhost:8080`, versucht er zuerst `::1` (IPv6). Rootless Podman leitet im **Standard-Netzwerk** den Port über `pasta` weiter (das ist ab Podman 5 so). `pasta` nimmt Verbindungen auf `::1` an, reicht sie im Container aber an eine Adresse weiter, auf der der Master nicht lauscht, und setzt sie zurück. Mal wird `::1` genommen (Fehler), mal IPv4 (Erfolg), daher der zufällige Ausfall.

- **Erkennen** (auf dem Master-Host, 30 Anfragen):
  ```bash
  for i in $(seq 30); do curl -s --noproxy '*' -o /dev/null -w "%{http_code} " http://localhost:8080/login; done; echo
  ```
  Eine Mischung aus `200` und `000` bedeutet Ursache 2. Mit `127.0.0.1` statt `localhost` kommt nur `200`. Außerdem zeigt `ss -ltnp | grep 8080` den Prozess `pasta` als Besitzer des Ports.
- **Lösung A, empfohlen (auf dem Master-Host, ohne Änderung am Proxy):** Dem Master ein eigenes Podman-Netzwerk geben. Dann hält `rootlessport` den Port, und `localhost` funktioniert.
  1. Datei `~/.config/containers/systemd/podmanmanager.network` anlegen mit dem Inhalt:
     ```ini
     [Network]
     ```
  2. Im Master-Quadlet im Abschnitt `[Container]` die Zeile `Network=podmanmanager.network` ergänzen (`PublishPort=8080:8080` bleibt).
  3. `systemctl --user daemon-reload` und `systemctl --user restart podmanmanager-master`.
  4. Den Test von oben wiederholen: Er muss nur noch `200` liefern, und `ss -ltnp | grep 8080` zeigt jetzt `rootlessport`.
  Bestätigt auf Rocky Linux 9 mit Podman 5.8.5.
- **Lösung B (im Proxy):** Statt `localhost` die IPv4-Adresse `127.0.0.1` eintragen (Beispiele unten).
- **Hilft nicht:** `PublishPort=0.0.0.0:8080:8080` (`pasta` lauscht trotzdem auf IPv4 und IPv6) und eine längere Keep-Alive-Zeit des Masters (`KEEP_ALIVE_TIMEOUT`).

#### Beispiel-Konfigurationen für den Proxy

Apache (Module `proxy`, `proxy_http` und `headers` laden; auf Rocky/RHEL mit SELinux zusätzlich `setsebool -P httpd_can_network_connect on`):

```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"
ProxyPass        / http://127.0.0.1:8080/
ProxyPassReverse / http://127.0.0.1:8080/
```

Wird der vhost von einer Konfigurationsverwaltung (z. B. Ansible oder Puppet) erzeugt, gehören dieselben Zeilen dort hinein; eine Änderung direkt in `/etc/httpd/…` würde beim nächsten Lauf überschrieben.

nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Hinweis zum Testen mit `curl` auf einem Rechner mit gesetzter Umgebungsvariable `http_proxy`: den Zielhost in `no_proxy` aufnehmen oder `--noproxy '*'` verwenden, sonst läuft die Anfrage über den Firmen-Proxy und es kommt ein Timeout, der mit dem Fehler nichts zu tun hat.

## Hilfe und About
In der Navigationsleiste öffnet **Help** das Git-Repository in einem neuen Tab. **About** zeigt einen Dialog mit Name, Version, Ersteller, Copyright (Apache-2.0) und ob auf Docker Hub eine neuere Version verfügbar ist.

Die Update-Prüfung läuft beim Öffnen des Dialogs (nur angemeldet) und fragt die Tags des Docker-Hub-Repositories auf **zwei Wegen gleichzeitig** ab; der erste Treffer gilt:
- **Registry-API** (dieselben Hosts wie `podman pull docker.io/…`): `auth.docker.io` (anonymes Pull-Token) und `registry-1.docker.io` (Tag-Liste);
- **Docker-Hub-Web-API:** `hub.docker.com`.

Es genügt, dass **einer** der beiden Wege erreichbar ist (Port 443). Wenn dein Netz `docker.io`-Pulls erlaubt, aber `hub.docker.com` sperrt, funktioniert der Registry-Weg. Verglichen wird die höchste Version `x.y.z` mit der laufenden; das Ergebnis (auch ein Fehler) wird 5 Minuten zwischengespeichert, mehrere Benutzer teilen sich also eine Abfrage. Es gibt keine Prüfung im Hintergrund, nur beim Öffnen des Dialogs. **Proxy:** Ist in der Umgebung des Masters ein HTTP-Proxy gesetzt (`https_proxy`/`HTTPS_PROXY`, optional `no_proxy`/`NO_PROXY`), läuft die Update-Prüfung automatisch darüber (CONNECT-Tunnel; `http://[user:pass@]proxy:port`, gleiche Schreibweise wie üblich). Podman reicht die Proxy-Variablen des Hosts standardmäßig in Container weiter, ein Eintrag im Quadlet ist dann nicht nötig. **Nur** die Update-Prüfung nutzt den Proxy, nie die Verbindungen zu den Agents. **TLS-Inspektion (Firmenzertifikat):** Entschlüsselt der Proxy HTTPS (z. B. Cisco WSA), zeigt der Dialog `SELF_SIGNED_CERT_IN_CHAIN` oder `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. Dann muss der Master die Firmen-CA kennen:
1. Die CA-Datei (PEM) bereitstellen, z. B. vom Host kopieren (`/etc/pki/ca-trust/source/anchors/` bei RHEL, `/usr/local/share/ca-certificates/` bei Debian/Ubuntu) oder die Kette vom Proxy auslesen: `openssl s_client -connect auth.docker.io:443 -proxy <proxy>:<port> -showcerts </dev/null` (die Zertifikate bis zur Wurzel in eine Datei).
2. Die Datei dem Master zugänglich machen und `NODE_EXTRA_CA_CERTS=/pfad/zur/corp-ca.pem` setzen. Bei einem Container: Datei per Volume einbinden. Beispiel (Quadlet): `Volume=%h/.config/podmanmanager/corp-ca.pem:/etc/corp-ca.pem:ro,Z` und `Environment=NODE_EXTRA_CA_CERTS=/etc/corp-ca.pem`; bei `docker run`/`podman run`: `-v /pfad/corp-ca.pem:/etc/corp-ca.pem:ro -e NODE_EXTRA_CA_CERTS=/etc/corp-ca.pem`; beim systemd-Dienst: `NODE_EXTRA_CA_CERTS=…` in `master.env`.
3. Master neu starten.

`NODE_EXTRA_CA_CERTS` ergänzt die normalen Zertifikate und gilt für alle ausgehenden TLS-Verbindungen des Masters (auch LDAPS ohne eigene CA). Nur eine CA eintragen, der du vertraust. Auf einem echten Host hinter einem WSA-Proxy mit TLS-Inspektion bestätigt. Ausführliche Schritte im Quadlet-Fall: [`deployment/quadlet/README.md`](../deployment/quadlet/README.md).

**Images aus eigenem Registry (Nexus, Harbor …):** Der Master erreicht Docker Hub dann oft nicht, und der Dialog zeigt `registry: TIMEOUT, hub: TIMEOUT`. Mit `UPDATE_CHECK_REGISTRY` fragt er stattdessen die Tag-Liste deines Registrys ab (`https://<registry>/v2/<repo>/tags/list`, nur lesend und anonym; ein Bearer-Token holt er sich bei Bedarf selbst vom selben Host). Bei einem Nexus-Proxy-Repository auf Docker Hub reicht meist:

```ini
Environment=UPDATE_CHECK_REGISTRY=nexus.firma.de
# nur falls das Image im Registry anders heißt als bei Docker Hub:
# Environment=UPDATE_CHECK_REPO=petrecalinoiu/podmanmanager-master
```

`UPDATE_CHECK_REPO` ist der Repository-Pfad, wie er im Image-Namen hinter dem Host steht (`podman pull nexus.firma.de/<repo>`). Die Firmen-CA kommt wie oben aus `NODE_EXTRA_CA_CERTS`. Der Dialog nennt dann den Registry-Host statt Docker Hub, z. B. `registry: TIMEOUT`. Verlangt dein Registry eine Anmeldung, bleibt nur `UPDATE_CHECK=off`. Das eigentliche Update (Image ziehen) ist davon unabhängig und läuft wie bisher über den Registry im Image-Namen.

Sind beide Wege gesperrt, zeigt der Dialog „Update check unavailable“ mit der Ursache je Weg, z. B. `registry: ECONNREFUSED, hub: ECONNREFUSED` (`ENOTFOUND` = Name nicht auflösbar, `ETIMEDOUT`/`ECONNREFUSED` = gesperrt oder Proxy nötig, `PROXY_403`/`PROXY_407` = Proxy lehnt ab bzw. verlangt Anmeldung, `UNABLE_TO_VERIFY_LEAF_SIGNATURE` = unbekanntes Zertifikat, `HTTP_429` = Docker Hub drosselt); mit `UPDATE_CHECK=off` findet gar keine Anfrage statt. Es werden keine Daten über die Installation übertragen.

## Eigener Navbar-Text oder Logo (optional)

Unter *Einstellungen* → *Darstellung* (nur Administratoren) lässt sich der Name in der Navigationsleiste ändern:

- **Navbar-Text:** bis zu 40 Zeichen; Leerraum wird zusammengefasst, Steuerzeichen werden entfernt.
- **Logo:** PNG, JPEG, GIF, WebP oder SVG bis 512 KB. Ist ein Logo gesetzt, ersetzt es den Text (der Text dient als Alternativtext). Zu große Bilder werden **skaliert**: Rasterbilder über 512 × 128 Pixel verkleinert der Browser vor dem Hochladen (Seitenverhältnis bleibt, nie vergrößert; ein animiertes GIF wird dabei zum Standbild); in der Leiste selbst wird jedes Logo auf höchstens 32 Pixel Höhe und 224 Pixel Breite eingepasst.
- Ohne Text und ohne Logo erscheint **PodmanManager**. *Auf Standard zurücksetzen* entfernt beides, *Logo entfernen* nur das Logo.

Die Einstellung liegt in der Master-Datenbank (Backup wie sonst) und gilt für alle Benutzer. Auf der Login- und der Setup-Seite bleibt der Standardname.

## SSO mit SAML 2.0 (optional)

Zusätzlich zu LDAP kann die Anmeldung per SAML 2.0 über einen Identitätsanbieter erfolgen (ADFS, Microsoft Entra ID, Okta, Keycloak oder eigener Anbieter; Single Sign-on). Einrichtung unter *Einstellungen → Registerkarte „SAML“*, Schritt für Schritt je Anbieter (ADFS 2022, Entra ID, Okta, Keycloak, eigener) in [SSO mit SAML 2.0](sso.md). Voraussetzung ist eine öffentliche https-Adresse des Masters (Reverse Proxy). Agent-Gruppen bekommen ein Feld *SAML-Gruppe* (z. B. `CORP\Team-A`).

## Erster Start
`http://<master>:8080` öffnen → Passwort für das lokale Konto **`admin`** anlegen (mind. 10 Zeichen). Anmeldung danach mit Benutzername `admin`. **Direkt nach dem Start setzen:** solange kein Passwort existiert, kann es jeder mit Netzwerkzugriff anlegen. Danach unter **Hosts** die Agents hinzufügen (Adresse `http://<ip>:9126` + Token des Agents).

## LDAP / Active Directory (optional)
Unter **Einstellungen → Registerkarte „LDAP“** (nur für Administratoren sichtbar) können AD-Benutzer zur Anmeldung berechtigt werden. Es gibt zwei Arten von Zugriff:

- **Administratoren-Gruppe** (optional, ein AD-Gruppen-DN): Mitglieder sehen und verwalten **alle** Agents und dürfen Hosts hinzufügen/entfernen/aktivieren/testen – aber **keine** Passwort-, LDAP- oder Gruppen-Einstellungen ändern.
- **Agent-Gruppen** (siehe unten): Mitglieder einer zugeordneten AD-Gruppe sehen und bedienen **nur** die Agents ihrer Gruppen.

**Bestätigt:** Die LDAP-Anmeldung funktioniert mit einem echten Active Directory (vom Betreiber getestet). Für Besonderheiten Ihres Verzeichnisses (verschachtelte Gruppen, interne CA, StartTLS) zuerst *Test connection* nutzen.

Bei „Angemeldet als“ (Einstellungen) zeigt der Master LDAP-Benutzern „Anzeigename (Kontoname)“, z. B. „Max Mustermann (MustermannM)“. Beides liest er in derselben Suche, die den Benutzer findet (`displayName`, `sAMAccountName`), eine Änderung im AD ist dafür nicht nötig; fehlt `displayName`, steht nur der Kontoname dort.

### Andere Verzeichnisserver als Active Directory

Die Voreinstellungen sind die von Active Directory. Für OpenLDAP, FreeIPA, 389 DS und andere gibt es in der Registerkarte „LDAP“ die **Vorlage für den Verzeichnisserver** (Auswahlliste). Sie trägt **Benutzerfilter**, **Attribute für Konto- und Anzeigenamen** und die **Gruppenprüfung** mit den üblichen Werten ein; gespeichert wird erst mit „Speichern“. Die Werte stammen aus der Dokumentation der Hersteller und sind **nicht gegen echte Server geprüft**: Prüfen Sie sie mit „Verbindung testen“ und einem Testbenutzer.

| Vorlage | Konto-Attribut | Anzeigename | Gruppenprüfung |
|---|---|---|---|
| Active Directory, Samba AD | `sAMAccountName` | `displayName` | verschachtelt (Matching Rule *in chain*) |
| OpenLDAP (groupOfNames) | `uid` | `cn` | Attribut an der Gruppe: `member` |
| OpenLDAP (groupOfUniqueNames) | `uid` | `cn` | Attribut an der Gruppe: `uniqueMember` |
| OpenLDAP (posixGroup) | `uid` | `cn` | Attribut an der Gruppe: `memberUid` (Anmeldename) |
| OpenLDAP (memberOf-Overlay), JumpCloud, Univention | `uid` | `cn` bzw. `displayName` | Attribut am Benutzer: `memberOf` |
| FreeIPA / Red Hat IdM | `uid` | `displayName` | Attribut am Benutzer: `memberOf` |
| 389 Directory Server, Apache Directory Server | `uid` | `cn` | Attribut an der Gruppe: `member` |
| OpenText / Novell eDirectory | `cn` | `fullName` | Attribut an der Gruppe: `member` |
| Oracle Unified Directory / DSEE | `uid` | `cn` | Attribut am Benutzer: `isMemberOf` |

- **Welche Namen ein Benutzer eintippen darf** (Kontoname, Mailadresse, User Principal Name), bestimmt der **Benutzerfilter**; die Vorlagen enthalten die üblichen Varianten, `{username}` wird durch die Eingabe ersetzt.
- **Gruppenprüfung:** *Active Directory* erkennt auch **verschachtelte** Gruppen. Die beiden anderen Arten prüfen nur die **direkte** Mitgliedschaft: *Attribut am Benutzer* (der Benutzereintrag nennt seine Gruppen, z. B. `memberOf`) oder *Attribut an der Gruppe* (der Gruppeneintrag nennt seine Mitglieder: `member`/`uniqueMember` mit dem DN des Benutzers, `memberUid` mit dem Anmeldenamen). Der Attributname steht im Feld *Attribut der Gruppenmitgliedschaft*.
- **Angezeigt** wird bei „Angemeldet als“ „Anzeigename (Kontoname)“ aus den beiden Attributen. Der Kontoname ist auch der Benutzername der Sitzung.
- Die Gruppen-DNs (Administratoren-Gruppe und die Gruppen der Agent-Gruppen) tragen Sie wie bei Active Directory ein; bei `memberUid` muss der Gruppeneintrag selbst existieren (`posixGroup`).

Das lokale Konto `admin` bleibt als Notzugang immer aktiv (ein AD-Benutzer namens `admin` kann sich deshalb nicht per LDAP anmelden). **Administratoren** sind das lokale `admin`-Konto und die Mitglieder der Administratoren-Gruppe (LDAP bzw. SSO): Sie haben dieselben Rechte, auch für die Einstellungen; nur das Passwort des lokalen Kontos ändert allein dieses Konto.

| Feld | Beispiel | | Beispiel |
|---|---|
| Server URL | `ldaps://dc.example.com:636` (empfohlen) oder `ldap://dc.example.com` + *StartTLS* |
| CA-Zertifikat (PEM) | Nur nötig, wenn das Zertifikat des Domain Controllers nicht von einer öffentlich/systemweit vertrauten CA stammt (interne CA). Mehrere Zertifikate hintereinander sind erlaubt. |
| Dienstkonto | `CN=svc-podman,OU=Service,DC=example,DC=com` oder `svc-podman@example.com` – ein normales Domänenkonto mit Leserechten genügt |
| Passwort Dienstkonto | wird mit `MASTER_SECRET_KEY` verschlüsselt gespeichert; leer lassen = bisheriges behalten |
| Suchbasis | `DC=example,DC=com` (oder eine OU) |
| Benutzerfilter | Standard: `(&(objectClass=user)(objectCategory=person)(\|(sAMAccountName={username})(userPrincipalName={username})))` – Anmeldung mit `jdoe` oder `jdoe@example.com`; `{username}` wird ersetzt |
| Administratoren-Gruppe (DN, optional) | `CN=PodmanManager-Admins,OU=Groups,DC=example,DC=com` – leer lassen, wenn es keinen LDAP-Vollzugriff geben soll |

Ablauf der Anmeldung: Dienstkonto bindet → Benutzer per Filter suchen (genau 1 Treffer) → Gruppenmitgliedschaft prüfen (**inkl. verschachtelter Gruppen**, AD-Regel `1.2.840.113556.1.4.1941`): erst die Administratoren-Gruppe, sonst alle zugeordneten Agent-Gruppen → ohne Treffer wird die Anmeldung abgelehnt (ohne das Passwort zu prüfen) → Passwort per Bind als Benutzer prüfen. Leere Passwörter werden abgewiesen.

**Vor dem Aktivieren** mit *Test connection* prüfen (optional mit Testbenutzer): Dienstkonto-Bind, Administratoren-Gruppe und alle zugeordneten Gruppen vorhanden, Benutzer gefunden und **welchen Zugriff er hätte** („alle Agents“ oder die Namen seiner Agent-Gruppen). Der Test prüft kein Benutzerpasswort. Speichern ändert nichts an bestehenden Sitzungen.

Hinweise:
- Die **primäre Gruppe** (meist „Domain Users") steht nicht in `memberOf`; als Gruppe daher eine normale Sicherheitsgruppe wählen.
- Änderungen der **AD-Mitgliedschaft** wirken bei der **nächsten Anmeldung**; bereits angemeldete Benutzer behalten ihre Sitzung bis zu 8 Stunden. Änderungen an der **Zuordnung Agent ↔ Gruppe** (und das Löschen einer Gruppe) gelten dagegen **sofort**, auch für laufende Sitzungen.
- Deaktivierte oder gesperrte AD-Konten werden vom Verzeichnis abgewiesen.
- Ohne `ldaps://`/StartTLS gehen Passwörter unverschlüsselt über das Netz (die Oberfläche warnt).
- Ist das Verzeichnis nicht erreichbar, erscheint „Directory login is currently unavailable"; die lokale Anmeldung bleibt möglich.

### Agent-Gruppen
Unter **Einstellungen → Registerkarte „Zugriff“ (Agent-Gruppen)** (nur Administratoren); auf einem echten Active Directory bestätigt:

1. Gruppe anlegen: Name (z. B. „Team A“) und **AD-Gruppen-DN** (z. B. `CN=Team-A,OU=Groups,DC=example,DC=com`).
2. Die Agents ankreuzen, die diese Gruppe verwalten darf. Ein Agent darf in **mehreren** Gruppen sein; ein Benutzer in mehreren Gruppen erhält die **Vereinigung** ihrer Agents.
3. Mit *Test connection* und einem Testbenutzer prüfen, welchen Zugriff er bekäme.

Was Gruppenmitglieder (ohne Administratoren-Gruppe) sehen und dürfen:
- Dashboard, Hosts und Container **nur für ihre Agents** (Zahlen und Listen enthalten keine anderen Hosts).
- Container der eigenen Agents ansehen, starten, stoppen, neustarten. Container anderer Agents sind weder per Liste noch per direkter URL erreichbar.
- **Keine** Host-Verwaltung (hinzufügen, entfernen, aktivieren/deaktivieren, testen) und keine Einstellungen.

Ein Benutzer, der weder in der Administratoren-Gruppe noch in einer zugeordneten Gruppe ist, kann sich nicht anmelden. Eine Gruppe ohne Agents gewährt Anmeldung, aber keine Hosts.

### Container verstecken
Unter **Einstellungen → Registerkarte „Zugriff“ (versteckte Container)** (nur Administratoren) lassen sich Container per Namensmuster vor Benutzern **ohne vollen Zugriff** (Mitglieder von Agent-Gruppen) verbergen, zum Beispiel die Container von PodmanManager selbst. Auf einem echten Active Directory mit eingeschränkten Benutzern bestätigt.

- **Muster:** ein Eintrag pro Zeile, `*` und `?` als Platzhalter, Groß-/Kleinschreibung egal. Erlaubt sind Buchstaben, Ziffern und `. _ - * ?`; Zeilen mit `#` sind Kommentare; höchstens 100 Muster. Beispiel: `podmanmanager*` versteckt `podmanmanager-agent` und `podmanmanager-master`; `*-secret` versteckt alles, was auf `-secret` endet.
- **Wirkung für eingeschränkte Benutzer:** Der Container fehlt in der Container-Liste und **in allen Zahlen** (Dashboard, Spalte „Containers“ in der Hostliste), die Detailseite meldet „nicht gefunden“, und Start/Stopp/Neustart werden abgelehnt (der Master prüft vor jeder Aktion den aktuellen Namen beim Agent). Der lokale `admin` und die LDAP-Administratoren-Gruppe sehen weiterhin alles.
- **Global:** Die Liste gilt für alle eingeschränkten Benutzer, nicht pro Gruppe. Änderungen wirken sofort, auch in laufenden Sitzungen.
- **Test:** Mit dem Feld „Test a container name“ lässt sich prüfen, ob ein Name versteckt würde.

## Firewall
Port 8080 nur für berechtigte Netze freigeben, nie ins Internet (siehe [Sicherheit](security.md)).

## Zwei-Faktor-Anmeldung (TOTP)

Der lokale Administrator `admin` und lokale Benutzer können unter *Einstellungen → Allgemein* einen zweiten Faktor einrichten: nach dem Passwort folgt ein 6-stelliger Code aus einer Authenticator-App (Aegis, Google Authenticator, Microsoft Authenticator, 2FAS u. a.; Standard-TOTP, SHA-1, 30 Sekunden). Der Master zeigt dazu einen QR-Code, den er selbst erzeugt (nichts geht an einen Dienst im Internet), und den Schlüssel zur Handeingabe. Aktiv wird der zweite Faktor erst, wenn ein gültiger Code eingegeben wurde. Dann erscheinen **10 Wiederherstellungscodes**, die nur einmal angezeigt werden und je einmal gelten (gespeichert wird nur ein Hash).

- Ein Code gilt nur einmal; eine Abweichung der Uhr von einem Schritt (30 s) wird toleriert. Fehlversuche zählen in dieselbe Sperre wie Passwörter (5 pro Minute und Konto); nach fünf falschen Codes endet die Anmeldung.
- Ausschalten und neue Wiederherstellungscodes verlangen das aktuelle Passwort. Das TOTP-Geheimnis liegt verschlüsselt (AES-256-GCM mit `MASTER_SECRET_KEY`) in der Datenbank.
- *Zweiten Faktor für lokale Konten verlangen* (nur Administratoren): Konten ohne zweiten Faktor müssen ihn beim nächsten Seitenaufruf einrichten, ausschalten ist dann gesperrt. LDAP- und SSO-Konten sind nicht betroffen, dort liegt der zweite Faktor beim Verzeichnis bzw. Identitätsanbieter.
- Administratoren setzen den zweiten Faktor eines lokalen Benutzers im Reiter *Lokale Benutzer* zurück.
- Im Audit-Log stehen Einschalten, Ausschalten, neue Codes, Zurücksetzen sowie bei der Anmeldung „mit zweitem Faktor“ bzw. „mit Wiederherstellungscode“.
- Die Daten sind Teil der Datenbank-Sicherung. Passt nach einem Restore der `MASTER_SECRET_KEY` nicht, sind nur noch die Wiederherstellungscodes (oder der Notweg) nutzbar.

**Notweg (Gerät und Codes verloren):** Auf dem Host des Masters setzt ein Skript im Image den zweiten Faktor (und die Passkeys) eines Kontos zurück, ohne Passwort (wer im Container Befehle ausführen darf, kontrolliert die Datenbank ohnehin):

```bash
podman exec podmanmanager-master node /app/reset-2fa.mjs admin
```

Danach genügt das Passwort, und der zweite Faktor lässt sich neu einrichten. Der Eingriff steht im Audit-Log (Benutzer „host“).

**Konto-Sperre:** Nach `LOGIN_LOCK_ATTEMPTS` aufeinanderfolgenden Fehlversuchen (Passwort oder zweiter Faktor; Standard 10, erlaubt 3–100) wird ein lokales Konto für `LOGIN_LOCK_MINUTES` Minuten gesperrt (Standard 15, erlaubt 1–1440) und ist danach von selbst wieder frei. Administratoren entsperren Benutzer im Reiter *Lokale Benutzer*; das Konto `admin` entsperrt, wer Zugriff auf den Container hat:

```bash
podman exec podmanmanager-master node /app/unlock-account.mjs admin
```

Der Eingriff steht im Audit-Log (Benutzer „host“, `account.unlock`).

## Passkeys (Anmeldung ohne Passwort)

`admin` und lokale Benutzer können unter *Einstellungen → Allgemein → Passkeys* beliebig viele (bis 10) Passkeys anlegen: Fingerabdruck, Gesicht, PIN, Sicherheitsschlüssel (FIDO2) oder die Passkey-Verwaltung von Betriebssystem und Passwortmanager. Auf der Anmeldeseite erscheint dann der Knopf **Mit Passkey anmelden**, ohne Benutzername und Passwort. Der Passkey verlangt Nutzerverifikation (Fingerabdruck, PIN, ...) und zählt deshalb als beide Faktoren: auch bei eingeschaltetem TOTP und bei „Zweiten Faktor verlangen“ entfällt dann der Code. Die Anmeldung mit Passwort bleibt bestehen (mit zweitem Faktor, falls eingerichtet).

**Voraussetzungen**
- **https** (oder `localhost`): Browser erlauben Passkeys nur in einem sicheren Kontext. Ein Master, der nur per `http://` im Management-Netz läuft, kann keine Passkeys anbieten (der Knopf erscheint dort nicht, das Panel erklärt es). Mit einem Reverse-Proxy mit TLS geht es.
- **Hostname statt IP-Adresse:** Ein Passkey gehört zum Hostnamen der Adresse (`master.example.com`); IP-Adressen sind als Passkey-Domäne nicht erlaubt. Ändert sich der Hostname, gelten die Passkeys nicht mehr (Passwort bleibt).
- **Reverse-Proxy:** Der Proxy muss `Host` bzw. `X-Forwarded-Host` und `X-Forwarded-Proto: https` unverändert an den Master geben, denn daraus leitet der Master die erwartete Adresse ab (siehe auch `ALLOWED_ORIGINS`).
- **Fehler „origin does not match“:** Einfachster Weg: den öffentlichen Hostnamen in `ALLOWED_ORIGINS` eintragen (z. B. `ALLOWED_ORIGINS=master.example.com`). Dann nimmt der Master für Passkeys die Adresse, die der Browser selbst im `Origin`-Kopf schickt, unabhängig davon, was der Proxy durchreicht (nur `https`, oder `http` bei `localhost`). Ohne diesen Eintrag gilt: Die Meldung nennt beide Adressen, z. B. `browser: https://master.example.com, master expects: http://master.example.com`. Die Adresse des Browsers ist die richtige; der Master leitet seine aus den Proxy-Kopfzeilen ab. Erwartet er `http://…`, fehlt `X-Forwarded-Proto: https` (Apache: `RequestHeader set X-Forwarded-Proto "https"`). Erwartet er einen anderen Host oder Port, wird `Host` bzw. `X-Forwarded-Host` nicht unverändert durchgereicht (Apache: `ProxyPreserveHost On`).

Geprüft werden Challenge (einmalig, 5 Minuten), Adresse (Origin) und Domäne, Nutzerpräsenz und -verifikation, Signatur (ES256 und RS256; der Master wertet den Hersteller-Nachweis nicht aus) und der Signaturzähler (ein Passkey, dessen Zähler nicht steigt, wird abgewiesen). Anlegen, Entfernen und Anmeldung stehen im Audit-Log. Das Zurücksetzen eines Benutzers (Reiter *Lokale Benutzer*) und das Notweg-Skript entfernen auch dessen Passkeys; die Passkeys gehören zur Datenbank-Sicherung.

## Auslastung der Container (Metriken)

Auf der Container-Detailseite (laufende Container) zeigt die Karte *Auslastung* Verläufe für CPU, Arbeitsspeicher (mit Limit), Netzwerk (ein/aus) und Platte (lesen/schreiben); die Container-Liste zeigt CPU und RAM des letzten Messwerts. Der Master fragt dafür alle `METRICS_INTERVAL` Sekunden (Standard `30`, 5 bis 3600) pro Host einmal die Zähler aller laufenden Container ab (`GET /api/v1/stats` am Agent) und rechnet die Raten aus zwei Messungen: CPU in Prozent **eines Kerns** (100 % = ein voller Kern; bei mehreren Kernen sind mehr als 100 % möglich), Netzwerk und Platte in Byte pro Sekunde.

Die Verläufe liegen **nur im Arbeitsspeicher** des Masters (nichts in der Datenbank, nach einem Neustart des Masters beginnen sie neu). `METRICS_KEEP_MIN` bestimmt, wie viele Minuten bleiben (Standard `60`, höchstens 1440, `0` = Messung aus, dann entfällt auch die Abfrage); je Container höchstens 2000 Punkte. Startet ein Container neu (Zähler springt zurück) oder war der Host nicht erreichbar, bleibt eine Lücke statt eines Ausreißers. Sichtbarkeit wie beim Container selbst (Agent-Gruppen, ausgeblendete Container).

**Voraussetzung:** Podman liefert diese Statistik nur auf Hosts mit **cgroup v2**. Auf cgroup v1 (z. B. ältere Enterprise-Distributionen) zeigt die Karte den Hinweis „nur mit cgroup v2“; prüfen mit `stat -fc %T /sys/fs/cgroup` (`cgroup2fs` = v2). Agent und Master müssen mindestens diese Version haben (der Agent braucht die Route `/api/v1/stats`).

## Audit-Log

Unter *Einstellungen → Audit* (alle Administratoren) steht, wer wann was getan hat: Anmeldungen (erfolgreich, fehlgeschlagen, abgewiesen, gesperrt) und Abmeldungen, Passwortänderungen, Start/Stopp/Neustart von Containern und Pods, Löschen und Aufräumen von Images, Hosts hinzufügen/entfernen/aktivieren/deaktivieren, Agent- und Master-Updates, Änderungen an Gruppen, lokalen Benutzern, LDAP, SSO, Branding und Ausblenden-Regeln sowie Backup-Download und Restore. Lesezugriffe (Seiten, Logs) werden nicht protokolliert. Es gibt Filter (Benutzer, Aktion, Ergebnis, Zeitraum), Seitenanzeige und einen CSV-Export (Zellen mit `=`, `+`, `-`, `@` am Anfang werden entschärft).

Einträge lassen sich in der Oberfläche weder ändern noch löschen. `AUDIT_KEEP_DAYS` (Standard `365`, `0` = unbegrenzt, höchstens 3650) löscht ältere Einträge automatisch. Die Tabelle ist Teil der Datenbank-Sicherung; ein Restore **ersetzt das aktuelle Log nicht**, der Restore selbst steht darin. Namen unbekannter Benutzer werden nie gespeichert (ein getippter Name kann ein Passwort sein), nur der Hinweis „unbekannter Benutzer“. Die angezeigte Adresse stammt aus `X-Forwarded-For` bzw. `X-Real-IP` des Reverse-Proxys und ist ohne Proxy, der diese Header selbst setzt, nicht verlässlich. Ein Fehler beim Schreiben des Logs blockiert nie die Aktion.

## Sicherung und Wiederherstellung per Button

Unter *Einstellungen → Allgemein* (nur für das lokale Konto `admin`) lädt *Sicherung herunterladen* eine konsistente Kopie der Datenbank (`podmanmanager-JJJJ-MM-TT.db`) bei laufendem Betrieb. Enthalten sind Hosts, Gruppen, lokale Benutzer, Administrator-Passwort (Hash), SSO-/LDAP-Einstellungen und Branding; Sitzungen und SSO-Zwischenspeicher nicht. Die Host-Tokens bleiben verschlüsselt und sind nur mit demselben `MASTER_SECRET_KEY` lesbar. Die Datei sicher aufbewahren.

*Wiederherstellen* ersetzt Hosts, Gruppen, lokale Benutzer, Administrator-Passwort und Einstellungen durch den Inhalt der hochgeladenen Datei (auch älterer Versionen) und beendet alle Sitzungen. Vorher prüft der Master die Datei (SQLite-Kopf, Integrität, erwartete Tabellen, Lesbarkeit der Host-Tokens mit dem aktuellen Schlüssel; ohne passenden Schlüssel nur mit ausdrücklicher Option). Die bisherige Datenbank bleibt als `master.db.bak` neben der Datendatei. **Automatische Sicherungen:** Mit `BACKUP_KEEP=<Anzahl>` (z. B. `7`; Standard `0` = aus, höchstens 365) schreibt der Master beim Start und danach täglich (UTC) eine Kopie nach `backups/master-JJJJ-MM-TT.db` neben der Datenbank (bei `DATABASE_URL=file:/data/master.db` also `/data/backups`) und behält die neuesten. Die Liste steht unter *Einstellungen → Allgemein*; jede Kopie lässt sich herunterladen oder mit einem Klick wiederherstellen. Die Kopien liegen auf demselben Volume und schützen nicht vor einem Plattenausfall; Dateien mit 0600. Eine Sicherung ohne Administrator wird nicht eingespielt (sie würde die Ersteinrichtung wieder öffnen).

Alternativ von Hand: `/data/master.db` kopieren, ideal bei gestopptem Master.

## Update / Backup
Container-Betrieb (Quadlet, `:latest`): Update per Web-UI, siehe [Quadlets](../deployment/quadlet/README.md#agent-per-web-ui-aktualisieren). Native Installation: `git pull && npm ci && npm run build -w apps/master && sudo systemctl restart podmanmanager-master`.
Backup: `master.db` (+ `-wal`/`-shm`) und `MASTER_SECRET_KEY`.
