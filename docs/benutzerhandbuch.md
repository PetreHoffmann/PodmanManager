# PodmanManager – Benutzerhandbuch

**Für alle, die Anwendungen auf den Servern Ihres Unternehmens im Blick behalten oder neu starten müssen – ohne technische Vorkenntnisse und ohne Administrator-Rechte.**

> Die Bilder in diesem Handbuch zeigen Beispieldaten. Bei Ihnen heißen Rechner und Anwendungen anders.

## Inhalt

1. [Wofür gibt es PodmanManager?](#1-wofür-gibt-es-podmanmanager)
2. [Anmelden und Abmelden](#2-anmelden-und-abmelden)
3. [Die Oberfläche im Überblick](#3-die-oberfläche-im-überblick)
4. [Dashboard: der schnelle Überblick](#4-dashboard-der-schnelle-überblick)
5. [Hosts: Ihre Rechner](#5-hosts-ihre-rechner)
6. [Container: Ihre Anwendungen](#6-container-ihre-anwendungen)
7. [Pods: zusammengehörende Anwendungen](#7-pods-zusammengehörende-anwendungen)
8. [Images: die Programmpakete](#8-images-die-programmpakete)
9. [Einstellungen, Über, Sprache](#9-einstellungen-über-sprache)
10. [Mit dem Smartphone](#10-mit-dem-smartphone)
11. [Was Sie nicht sehen und nicht ändern können](#11-was-sie-nicht-sehen-und-nicht-ändern-können)
12. [Wenn etwas nicht klappt](#12-wenn-etwas-nicht-klappt)
13. [Kleines Wörterbuch](#13-kleines-wörterbuch)
---

## 1. Wofür gibt es PodmanManager?

Ihr Unternehmen betreibt Anwendungen auf mehreren Rechnern (Servern). PodmanManager zeigt Ihnen auf **einer Webseite**, ob diese Anwendungen laufen, und erlaubt Ihnen, sie bei Bedarf **zu starten, zu stoppen oder neu zu starten** – ohne sich auf dem Server anzumelden.

Sie können damit:

- sehen, welche Rechner und Anwendungen es gibt und ob alles läuft,
- eine Anwendung starten, stoppen oder neu starten,
- nachlesen, was eine Anwendung zuletzt gemeldet hat (die sogenannten **Logs**),
- sehen, wie viel Speicherplatz die Anwendungen auf einem Rechner belegen,
- die **Auslastung** (Prozessor, Arbeitsspeicher, Netzwerk, Festplatte) einer Anwendung als Diagramm verfolgen,
- nachsehen, welche **Images** (Programmpakete) auf den Rechnern liegen und welche davon benutzt werden.

PodmanManager **löscht und ändert keine Anwendungen**; neue Container und Pods legen nur Administratoren an. Für Sie gibt es nur Starten, Stoppen und Neustarten (und nur für die Rechner Ihrer Gruppe). Images können Sie nur ansehen; löschen dürfen sie nur Administratoren. Bedenken Sie aber, dass ein Stopp die Anwendung für alle Nutzer beendet. Mehr dazu in [Kapitel 6](#6-container-ihre-anwendungen) und [Kapitel 11](#11-was-sie-nicht-sehen-und-nicht-ändern-können).

## 2. Anmelden und Abmelden

**Anmelden**

1. Öffnen Sie die Adresse im Browser, die Ihnen Ihr Administrator genannt hat (zum Beispiel `http://master.firma.example:8080`).
2. Melden Sie sich an, auf **einem von zwei Wegen**:
   - **Mit Benutzername und Passwort:** Geben Sie Ihren **Benutzernamen** und Ihr **Passwort** ein und klicken Sie auf **Anmelden**. Es sind dieselben Zugangsdaten wie bei Ihrer normalen Anmeldung im Firmennetz.
   - **Mit SSO (Einmalanmeldung):** Klicken Sie auf **Mit SSO anmelden** (Ihr Unternehmen kann den Text geändert haben). Sie werden zur Anmeldung Ihres Unternehmens weitergeleitet und danach automatisch zurückgebracht. Sind Sie am Firmenrechner bereits angemeldet, geht das meist **ohne erneute Eingabe**.

![Anmeldeseite](screenshots/handbuch/01-anmeldung.png)

Der SSO-Knopf erscheint nur, wenn Ihr Administrator SSO eingerichtet hat. Ist zusätzlich die **nahtlose Anmeldung** eingeschaltet, sehen Sie die Anmeldeseite normalerweise gar nicht, sondern kommen direkt ins Dashboard. Nach **Abmelden** erscheint sie. Hat Ihr Unternehmen ein eigenes Logo eingestellt, sehen Sie es oben auf der Anmeldeseite; ganz unten steht die Versionsnummer von PodmanManager. Welchen Weg Sie nutzen, ist egal; Sie sehen danach dieselben Rechner und Anwendungen, nämlich die Ihrer Gruppen.

Oben rechts können Sie schon hier die **Sprache** wählen (Flaggen).

Gut zu wissen:

- Nach **mehreren falschen Eingaben innerhalb einer Minute** erscheint „Zu viele Fehlversuche. Bitte in einer Minute erneut versuchen.“ Warten Sie kurz und versuchen Sie es noch einmal. Nach **10 Fehlversuchen in Folge** (falsches Passwort oder falscher Code des zweiten Faktors) wird ein **lokales Konto für 15 Minuten gesperrt** und ist danach von selbst wieder frei; dieselbe Meldung erscheint dann auch mit richtigem Passwort. Administratoren sehen die Sperre im Reiter *Lokale Benutzer* („gesperrt, noch … Min.“) und heben sie mit **Entsperren** auf.
- Wenn „Benutzername oder Passwort ungültig“ erscheint, obwohl Sie sicher sind: Fragen Sie Ihren Administrator, ob Ihr Konto für PodmanManager freigeschaltet ist.
- Wenn Sie sich per **SSO** erfolgreich anmelden, aber eine Meldung wie „Ihr Konto gehört zu keiner Gruppe“ erscheint, ist Ihr Konto noch keiner Gruppe zugeordnet. Der Administrator muss das einrichten. Erscheint stattdessen eine Fehlerseite des Unternehmens, melden Sie dem Administrator die genaue Meldung und die Uhrzeit.
- Aus Sicherheitsgründen werden Sie nach **8 Stunden automatisch abgemeldet** und müssen sich neu anmelden.

**Abmelden**

Klicken Sie oben rechts in der Navigationsleiste auf **Abmelden** (auf dem Handy im Menü). Das sollten Sie tun, wenn Sie einen Rechner mit anderen teilen.

**Hinweis bei SSO:** Das Abmelden beendet Ihre Sitzung in PodmanManager; Ihre Anmeldung im Firmennetz bleibt bestehen. Nach dem Abmelden verlangt PodmanManager beim nächsten Klick auf **Mit SSO anmelden**, dass Sie sich **erneut anmelden** (Benutzername und Passwort). Haben Sie einen Firmenrechner mit automatischer Windows-Anmeldung, kann das ohne Eingabe gehen, weil Ihr Windows-Konto die Anmeldung übernimmt. Auf einem fremden oder gemeinsam genutzten Rechner melden Sie sich daher zusätzlich vom Windows-Konto bzw. Firmennetz ab und schließen den Browser.

## 3. Die Oberfläche im Überblick

Oben sehen Sie die **Navigationsleiste**. Von dort erreichen Sie alle Bereiche:

![Navigationsleiste](screenshots/handbuch/11-navigation.png)

| Eintrag | Was Sie dort finden |
|---|---|
| **Dashboard** | Zahlen auf einen Blick: wie viele Rechner, Anwendungen und Pods laufen und wie viele Images, Netzwerke und Volumes es gibt |
| **Hosts** | Die Rechner, auf denen Ihre Anwendungen laufen, mit Zustand und Speicherplatz |
| **Container** | Alle einzelnen Anwendungen. Hier starten, stoppen, neu starten und Logs lesen |
| **Pods** | Anwendungen, die zusammengehören, als Gruppe |
| **Ressourcen** | Reiter **Images** (die Programmpakete), **Netzwerke** und **Volumes** (gespeicherte Daten) auf den Rechnern, nur zum Ansehen |
| **Einstellungen** | Wer Sie sind, was Sie sehen dürfen |
| **Hilfe** | Öffnet die Projektseite im Internet (in englischer Sprache) |
| **Über** | Version von PodmanManager und ob eine neuere Version verfügbar ist |
| **Abmelden** | Beendet Ihre Sitzung |
| **Flaggen** | Sprache wechseln: Englisch, Deutsch, Rumänisch, Spanisch |

**Wichtig:** Sie sehen nur die Rechner, für die Ihre **Gruppe** freigegeben ist. Das steht auf jeder Seite oben, zum Beispiel: *„Sie sehen nur die Agents Ihrer Gruppen: Team A.“* Fehlt ein Rechner, den Sie erwarten, ist er nicht für Ihre Gruppe freigegeben (siehe [Kapitel 12](#12-wenn-etwas-nicht-klappt)).

**Aktualisierung:** Die meisten Seiten aktualisieren sich **nicht von selbst**. Wenn Sie den aktuellen Stand sehen möchten, laden Sie die Seite neu (Taste **F5** oder das Neu-laden-Symbol im Browser). Nach einem Start, Stopp oder Neustart aktualisiert sich die Anzeige automatisch. Die **Container-Liste** und die **Detailseite** einer Anwendung laden sich selbst neu (etwa alle 30 Sekunden), solange die Auslastung eingeschaltet ist.

**Globale Suche:** Das Feld **Suche** in der Kopfzeile (Taste **/** springt hinein) durchsucht alle Hosts, die Sie sehen dürfen, nach Hosts, Containern, Pods, Images, Netzwerken und Volumes. Gesucht wird nach Namen, Image, ID und beim Netzwerk nach dem Subnetz (ein Teil genügt, Groß- und Kleinschreibung egal; mindestens 2 Zeichen). Die Treffer stehen nach Art gruppiert; ein Klick öffnet die Detailseite bzw. die gefilterte Liste. Hosts, die nicht antworten, werden übersprungen und genannt. Logs und Umgebungsvariablen werden nicht durchsucht; für Sie versteckte Container erscheinen nicht.

**Tabellen sortieren:** In den Listen **Hosts**, **Container**, **Pods** und **Ressourcen** (Images, Netzwerke, Volumes) sortieren Sie mit einem **Klick auf die Spaltenüberschrift**. Der erste Klick sortiert **aufsteigend** (▲), der zweite **absteigend** (▼), der dritte stellt die **Standardreihenfolge** wieder her (↕ zeigt, dass eine Spalte sortierbar ist). Zahlen in Namen werden als Zahlen verglichen (`web-2` steht vor `web-10`), Versionen nach ihrer Nummer (`0.9.2` vor `0.28.0`), Zeiten nach der Uhrzeit. Fehlende Werte (zum Beispiel ein Strich) stehen **immer am Ende**. Ihre Filter bleiben beim Sortieren erhalten. Die Sortierung steht in der Adresse des Browsers; mit einem **Lesezeichen** oder einem weitergegebenen Link kommen Sie genau wieder auf diese Ansicht.

## 4. Dashboard: der schnelle Überblick

![Dashboard](screenshots/handbuch/02-dashboard.png)

Das Dashboard besteht aus vier Reihen mit Zahlen. **Die Kacheln sind anklickbar:** *Hosts* öffnet die Host-Liste, *Container* und *Pods* öffnen die jeweilige Liste. Bei Containern und Pods führen auch *laufend*, *gestoppt* und *eingeschränkt* dorthin, schon mit dem passenden Status-Filter. In der Reihe der Ressourcen öffnen die Kacheln die Seite **Ressourcen**.

- **Hosts:** wie viele Rechner Sie sehen, davon *erreichbar*, *nicht erreichbar* und *deaktiviert / ausstehend*.
- **Container:** wie viele Anwendungen es gibt, davon *laufend* und *gestoppt*.
- **Pods:** wie viele Gruppen es gibt, davon *laufend*, *eingeschränkt* (ein Teil läuft nicht) und *gestoppt*.
- **Ressourcen:** wie viele **Images**, **Netzwerke** und **Volumes** es auf Ihren Rechnern gibt und wie viel Speicher die Images (**Images-Größe**) und die Volumes (**Volumes-Größe**) zusammen belegen. Die Images-Größe zählt gemeinsame Schichten je Rechner nur einmal (wie `podman system df`). Ein Klick auf eine dieser Kacheln öffnet die passende Seite unter **Ressourcen**. Die beiden Größen erscheinen mit kurzer Verzögerung, weil die Rechner sie erst ermitteln müssen; steht eine Kachel orange, haben einzelne Rechner nicht geantwortet.

**Farben:** Grün bedeutet „in Ordnung“, Rot „Problem“, Orange „aufpassen“. Eine Zahl bei **Nicht erreichbar** ist ein Grund, bei Ihrem Administrator nachzufragen.

Erscheint ein orangefarbener Hinweis wie *„Die Container-Zahlen enthalten 1 Host(s) nicht, die nicht abgefragt werden konnten“*, war ein Rechner gerade nicht erreichbar. Seine Anwendungen sind dann in den Zahlen nicht enthalten. Entsprechend weist *„Die Zahlen zu Images und Netzwerken enthalten 1 Host(s) nicht …“* darauf hin, dass ein Rechner bei diesen Zahlen fehlt; bei einer **gelben** Volumes-Zahl zeigt ein Hinweis (Maus darüberhalten) an, wie viele Rechner keine Angabe geliefert haben.

## 5. Hosts: Ihre Rechner

Unter **Hosts** sehen Sie jeden Rechner, den Sie sehen dürfen, in einer Zeile:

![Hosts](screenshots/handbuch/03-hosts.png)

| Spalte | Bedeutung |
|---|---|
| **Agent-ID** | Name des Rechners bzw. des kleinen Hilfsprogramms darauf (siehe [Wörterbuch](#13-kleines-wörterbuch)). Der Rechnername, den das Gerät selbst meldet, steht im **Tooltip** (Maus darüberhalten); beim Rechner, auf dem PodmanManager selbst läuft, steht er direkt darunter |
| **Adresse** | Netzwerkadresse des Hilfsprogramms (für Sie meist uninteressant) |
| **Status** | **online** = alles in Ordnung, **eingeschränkt** = Rechner erreichbar, aber es gibt ein Problem mit der Anwendungs-Verwaltung, **offline** = nicht erreichbar, **deaktiviert** = vom Administrator abgeschaltet |
| **Letzter Heartbeat** | Wann der Rechner zuletzt geantwortet hat („Herzschlag“). Fahren Sie mit der Maus darüber, sehen Sie die genaue Zeit. Bei schmalen Fenstern ausgeblendet |
| **Podman** und **Agent** | Versionsnummern der Software (**Podman** bei schmalen Fenstern unter der Agent-ID; für Fragen an den Administrator hilfreich). Steht unter der Agent-Version **veraltet**, läuft auf dem Rechner eine ältere Version des Hilfsprogramms. Das beeinträchtigt Ihre Arbeit nicht; der Administrator kann es aktualisieren |
| **Container** | Anzahl der Anwendungen auf dem Rechner |
| **Speicher** | Wie viel Speicherplatz die Anwendungen insgesamt belegen. Die Aufteilung nach *Images* (Programmpakete), *Container* (laufende Anwendungen) und *Volumes* (gespeicherte Daten) und der „ungenutzte“ Teil, den man aufräumen könnte, stehen bei großen Fenstern darunter, sonst im **Tooltip** |

Die Spalten sind **sortierbar** (siehe [Kapitel 3](#3-die-oberfläche-im-überblick)). Als Benutzer können Sie hier **nichts ändern**, nur ansehen. Rechner einrichten, deren Adresse ändern und die Hilfsprogramme aktualisieren (einzeln oder alle auf einmal) sind Administratoren vorbehalten.

**Einen neuen Rechner einrichten (nur Administratoren):** Über der Liste steht der Knopf **Neuen Agent einrichten**. Er öffnet eine eigene Seite, auf der Sie die Adresse des Rechners und einen Namen (Agent-ID) eintragen. Der Master erzeugt Token und Hash und zeigt danach fertige Dateien und Befehle zum Kopieren (Reiter **Quadlet**, **Quadlet + Secret**, **podman run** und **Hash**). Ein bereits laufender Agent lässt sich darunter manuell registrieren.

![Neuen Agent einrichten](screenshots/handbuch/20-agent-einrichten.png)

Sehen Sie in der Spalte **Speicher** statt Zahlen einen **orangefarbenen Text** oder nur einen Strich, kann der Rechner den Wert gerade nicht ermitteln. Das beeinträchtigt Ihre Anwendungen nicht. Melden Sie es Ihrem Administrator und geben Sie den angezeigten Text weiter.

## 6. Container: Ihre Anwendungen

Ein **Container** ist eine einzelne Anwendung (zum Beispiel ein Webserver oder eine Datenbank). Unter **Container** sehen Sie alle:

![Container-Liste](screenshots/handbuch/04-container.png)

**Die Liste**

- **Name** – anklicken öffnet die Detailseite.
- **Pod** – gehört die Anwendung zu einer Gruppe, steht hier deren Name (anklicken öffnet die Gruppe). Ein Strich bedeutet: keine Gruppe.
- **Host** – auf welchem Rechner sie läuft.
- **Image** – aus welchem Programmpaket sie gestartet wurde (bei schmalen Fenstern ausgeblendet, ebenso **Pod**).
- **Status** – **läuft** (grün) oder **beendet** (grau).
- **CPU** und **RAM** – wie viel Prozessor und Arbeitsspeicher die laufende Anwendung gerade nutzt (100 % bedeuten einen vollständig ausgelasteten Prozessorkern). Bei beendeten Anwendungen steht ein Strich. Die Spalten gibt es nur, wenn die Auslastung eingeschaltet ist.
- **Gestartet** – wann die Anwendung zuletzt gestartet wurde (Zeiten in UTC, siehe Hinweis bei den Logs). Wann sie angelegt wurde, steht im **Tooltip** am Namen.
- **Aktionen** – **Start**, **Stopp**, **Neustart**.

**Filtern:** Über der Liste können Sie nach **Host**, **Status** und **Containername** filtern. Wählen Sie etwas aus oder tippen Sie einen Namen (ein Teil genügt) und klicken Sie auf **Filtern**. Der gewählte **Host** wird für die Listen **Container**, **Pods** und **Ressourcen** in diesem Browser-Tab gemerkt, bis Sie **Alle Hosts** wählen; er verschwindet, wenn Sie den Tab oder den Browser schließen. Ein Link mit ausdrücklichem Host (etwa die Agent-ID in der Host-Liste) hat Vorrang.

**Sortieren:** Ein Klick auf eine Spaltenüberschrift sortiert die Liste (siehe [Kapitel 3](#3-die-oberfläche-im-überblick)). Nach **Status** stehen laufende Anwendungen zuerst, nach **CPU** oder **RAM** aufsteigend die mit der niedrigsten Last zuerst (absteigend die mit der höchsten); Anwendungen ohne Pod oder ohne Messwert stehen am Ende.

### Eine Anwendung starten, stoppen oder neu starten

- **Start** ist nur aktiv, wenn die Anwendung **nicht** läuft.
- **Stopp** ist nur aktiv, wenn sie **läuft**.
- **Neustart** geht immer.

**Stopp** und **Neustart** fragen zur Sicherheit nach:

![Rückfrage beim Stoppen](screenshots/handbuch/05-container-stoppen.png)

1. Klicken Sie auf **Stopp** (oder **Neustart**).
2. Es erscheint die Frage *„nginx-proxy“ stoppen?* Klicken Sie auf **Bestätigen** – oder auf **Abbrechen**, wenn Sie sich vertan haben.
3. Warten Sie einen Moment („Bitte warten …“). Danach meldet die Anwendung in Grün zum Beispiel *„Stopp erfolgreich: jetzt beendet“*. Klappt es nicht, erscheint eine **rote** Meldung mit dem Grund.

> **Bitte vorher überlegen:** Wer die Anwendung gerade nutzt, wird beim **Stoppen** getrennt und beim **Neustart** kurz unterbrochen. Stoppen Sie nur Anwendungen, für die Sie zuständig sind oder bei denen Sie dazu aufgefordert wurden.

Hinweis: Manche Anwendungen sind **für Sie ausgeblendet**, weil Ihr Administrator sie bewusst verborgen hat. Das ist kein Fehler.

**Quadlet-Container:** Hat der Administrator die Steuerung über systemd eingeschaltet, erscheinen Anwendungen, die systemd (Quadlet) betreibt, auch **gestoppt** in der Liste, mit dem Status *inaktiv*. Sie haben keine Detailseite, weil der Container gerade nicht existiert; mit **Start** startet systemd ihn wieder. **Stopp** und **Neustart** laufen bei solchen Anwendungen ebenfalls über systemd.

### Die Detailseite einer Anwendung

Ein Klick auf den Namen öffnet die Detailseite:

![Container-Details mit Logs](screenshots/handbuch/06-container-details.png)

Oben sehen Sie Name, Programmpaket (**Image**), **Status**, Rechner (**Host**), eventuell die **Pod**-Gruppe und die Zeiten. Darunter stehen dieselben Knöpfe **Start**, **Stopp**, **Neustart**.

**Auslastung:** Darunter zeigen vier Diagramme, wie stark die Anwendung in den letzten Minuten beansprucht wurde: **CPU** (Prozessor; 100 % sind ein ganzer Kern), **Arbeitsspeicher** (mit der gestrichelten Grenze, falls eine gesetzt ist), **Netzwerk** (empfangen und gesendet) und **Festplatte** (gelesen und geschrieben). Oben rechts im Diagramm steht der aktuelle Wert. **Fahren Sie mit der Maus über ein Diagramm** (auf dem Handy: tippen), sehen Sie die Werte zum nächstgelegenen Zeitpunkt mit Uhrzeit (Stunde:Minute) und – bei Netzwerk und Festplatte – für beide Linien. Die Diagramme füllen sich erst nach dem Start der Anwendung; „Noch keine Messwerte“ heißt, dass es noch zu früh ist. Auf Rechnern, die Podman-Statistiken nicht liefern können (ältere Linux-Einstellung *cgroup v1*), erscheint statt der Diagramme ein Hinweis; die übrigen Funktionen sind davon nicht betroffen. Ist die Auslastung ausgeschaltet, steht dort „Messung ist aus“.

**Logs lesen:** Ein Klick auf **Logs anzeigen** lädt die **letzten 150 Zeilen**, die die Anwendung geschrieben hat – eine Art Tagebuch der Anwendung. Neueste Zeilen stehen unten. **Aktualisieren** lädt neu. Zeilen in **Orange** sind Fehlermeldungen.

- Die Uhrzeiten in den Logs sind in **UTC** (Weltzeit). In Deutschland sind Sie im Winter eine Stunde, im Sommer zwei Stunden später.
- Logs ändern nichts. Sie zeigen nur an.
- **Vorsicht:** Logs können vertrauliche Angaben enthalten (zum Beispiel Namen oder interne Adressen). Geben Sie Auszüge nur weiter, wenn das erlaubt ist.

**Konfiguration (nur Administratoren):** Unter den Logs zeigt die Detailseite den Container als **podman run**-Befehl, als **Quadlet**-Datei und, wenn er in einem Pod läuft, als **Kube YAML**. Jeder Reiter hat einen **Kopieren**-Knopf. So lässt sich ein vorhandener Container auf einem anderen Rechner nachbauen:

![Konfiguration als Quadlet](screenshots/handbuch/19-konfiguration.png)

Die Ansicht wird aus dem laufenden Container rekonstruiert und enthält nur die Angaben des Erstellen-Formulars. Capabilities, Healthchecks, Entrypoint und Bind-Mounts fehlen. Umgebungsvariablen stehen im Klartext (oft Passwörter), deshalb sehen nur Administratoren diesen Bereich.

**Befehl ausführen (nur Administratoren, nur wenn freigegeben):** Läuft der Container und hat der Administrator des Rechners die Funktion am Agent eingeschaltet (`EXEC_ENABLED`), steht oben der Bereich **Befehl ausführen**. Sie geben einen Befehl ein (zum Beispiel `ls -l /data`), wählen ein Zeitlimit und bestätigen die Rückfrage. Der Befehl läuft einmal im Container; angezeigt werden Ausgabe, Fehlerausgabe und Exit-Code. Es gibt keine Shell-Sitzung, keine Eingabe und kein Terminal, die Ausgabe ist auf 64 KiB begrenzt. Jede Ausführung steht mit dem Befehl im Audit-Log.

**Löschen (nur Administratoren):** Bei **gestoppten** Containern, die **nicht von systemd (Quadlet) verwaltet** werden, steht in der Liste und in den Details der Knopf **Löschen** mit Rückfrage. Der Container wird entfernt, **Volumes bleiben erhalten**. Container, die systemd verwaltet (zum Beispiel PodmanManager selbst), und laufende Container haben den Knopf nicht; dort entfernen Sie die Unit bzw. stoppen den Container zuerst. Jedes Löschen steht im Audit-Log.

### Eine Anwendung anlegen (nur Administratoren)

Administratoren sehen über der Liste den Knopf **Container erstellen**. Das Formular legt auf einem Rechner einen Container aus einem Image an und startet ihn:

![Container erstellen](screenshots/handbuch/17-container-erstellen.png)

- **Host, Name, Image** sind Pflicht. Das Image wird vorher auf dem Rechner geladen; das kann etwas dauern.
- **Ports** (Host : Container), **Umgebungsvariablen**, **Volumes** (nur benannte; Host-Pfade, privilegierter Modus und Host-Netzwerk gibt es nicht), **Netzwerk**, **Neustart-Richtlinie**, **Speicherlimit** und **Befehl** sind optional. Hier wählbar ist auch ein vorhandener **Pod**; dann bestimmt der Pod Ports und Netzwerk.
- Unter dem Formular erscheinen live der **podman run**-Befehl, die **Quadlet**-Datei und das **Kubernetes-YAML** (`podman kube play`) mit **Kopieren**-Knopf, auch wenn Sie den Container gar nicht anlegen.
- Das **Speicherlimit** wirkt nur auf Rechnern mit cgroup v2. Auf einem Rechner mit cgroup v1 und rootless Podman ignoriert Podman es; das Formular zeigt dann einen orangefarbenen Hinweis.
- Der Container wird **nicht von systemd verwaltet**. Nach einem Neustart des Rechners startet er nur, wenn `podman-restart.service` für den Benutzer aktiv ist.

## 7. Pods: zusammengehörende Anwendungen

Ein **Pod** fasst mehrere Anwendungen zusammen, die nur gemeinsam sinnvoll sind, zum Beispiel ein Webshop aus Webserver und Programm. Unter **Pods** sehen Sie sie in einer Liste:

![Pods](screenshots/handbuch/07-pods.png)

- **Status:** **läuft** (alle Anwendungen laufen), **eingeschränkt** (ein Teil läuft nicht), **beendet** (nichts läuft).
- **Aktionen:** **Start**, **Stopp** und **Neustart** wirken auf **alle Anwendungen der Gruppe zugleich**. Bei einem *eingeschränkten* Pod sind sowohl Start (startet die fehlenden) als auch Stopp möglich. Auch hier gibt es die Rückfrage bei Stopp und Neustart.
- Filtern und Sortieren (Klick auf die Spaltenüberschrift) gehen wie bei den Containern. Nach **Container** sortieren Sie nach der Anzahl der enthaltenen Anwendungen.

Ein Klick auf den Namen öffnet die **Detailseite**:

![Pod-Details](screenshots/handbuch/08-pod-details.png)

Dort sehen Sie die **enthaltenen Anwendungen** mit ihrem Zustand. Der Eintrag mit der Markierung **INFRA** ist ein technischer Hilfsbaustein des Pods, den Sie ignorieren können. Mit **Logs anzeigen** lesen Sie die **gemischten Logs aller Anwendungen** der Gruppe. Vor jeder Zeile steht der Name der Anwendung, von der sie stammt.

**Einen Pod löschen (nur Administratoren):** Bei **gestoppten** Pods, die **nicht von systemd (Quadlet) verwaltet** werden, steht in der Liste und in den Details der Knopf **Löschen**. Das entfernt den Pod, seinen **Infra-Container** und **alle Container im Pod**; die Rückfrage nennt vorher deren Namen. **Volumes bleiben erhalten.** Pods, die systemd verwaltet (auch wenn nur einer ihrer Container von einer Unit stammt), und laufende oder teilweise laufende Pods haben den Knopf nicht. Jedes Löschen steht im Audit-Log.

**Einen Pod anlegen (nur Administratoren):** Über der Pod-Liste steht der Knopf **Pod erstellen**. Das Formular legt einen **leeren** Pod an (Name, Ports, Netzwerk, Hostname); er startet mit seinem ersten Container. Container treten ihm über das Feld **Pod** im Container-Formular bei. Auch hier zeigt die Seite zum Kopieren den Befehl `podman pod create` und eine Quadlet-Datei `<name>.pod`.

![Pod erstellen](screenshots/handbuch/18-pod-erstellen.png)

**Kubernetes-YAML importieren (nur Administratoren):** Neben **Pod erstellen** steht der Knopf **YAML importieren**. Wählen Sie den Host, fügen Sie das YAML ein oder laden Sie eine Datei (bis 128 KiB) und klicken Sie auf **Importieren und starten**. PodmanManager legt die Pods mit ihren Containern an (wie `podman kube play`) und startet sie; fehlende Images werden zuerst geladen, das kann Minuten dauern. Erlaubt sind `kind: Pod` und `Deployment` (bis zu 5 Pods, auch mehrere Dokumente mit `---`), Ports, Umgebungsvariablen, benannte Volumes (`persistentVolumeClaim`) und `emptyDir`, Speicher- und CPU-Limits. **Abgelehnt** wird mit einer Meldung, die das Feld nennt: privilegierte Container, Host-Netzwerk, Host-Pfade, zusätzliche Capabilities, Secrets, ConfigMaps und Annotations. Ein vorhandener Pod gleichen Namens wird **nie ersetzt**. Das Kube-YAML aus der Vorschau des Container-Formulars lässt sich so wieder einspielen.

## 8. Images: die Programmpakete

Unter **Ressourcen** finden Sie drei Reiter: **Images**, **Netzwerke** und **Volumes**. Netzwerke verbinden Container untereinander (Name, Subnetz, welche laufenden Container angeschlossen sind); Volumes sind die gespeicherten Daten der Anwendungen (Größe, „In Benutzung“ oder „Unbenutzt“). Alle drei sind für Sie nur zum Ansehen; Administratoren dürfen Unbenutztes löschen. Ein **Image** ist das „Programmpaket“, aus dem ein Container gestartet wird. Unter **Images** sehen Sie, welche Pakete auf den Rechnern Ihrer Gruppe liegen:

![Images](screenshots/handbuch/15-images.png)

| Spalte | Bedeutung |
|---|---|
| **Image** | Name und Version des Pakets, zum Beispiel `nginx:1.27`. Ein Paket mit mehreren Namen steht in mehreren Zeilen. Pakete ohne Namen heißen **„ohne Tag“** (meist Reste einer Aktualisierung) |
| **ID** | Kurzkennung des Pakets |
| **Host** | Auf welchem Rechner es liegt |
| **Größe** | Belegter Speicherplatz |
| **Container** | Wie viele Anwendungen dieses Paket gerade benutzen. **ungenutzt** heißt: keine |
| **Erstellt** | Wann das Paket gebaut wurde |

Mit dem Filter oben grenzen Sie nach **Host** oder **Image-Name** ein. Alle Spalten lassen sich per Klick **sortieren**; das gilt ebenso für die Reiter **Netzwerke** (Name, Treiber, Subnetz, Container, Host) und **Volumes** (Name, Treiber, Host, Größe, Nutzung, Erstellt). Sortieren Sie die Volumes nach **Größe**, finden Sie schnell die größten Datenspeicher; nach **Nutzung** stehen die benutzten Volumes zuerst. Die Markierung **wird von PodmanManager genutzt** bedeutet: Dieses Paket gehört zu PodmanManager selbst.

Als Benutzer können Sie Images **nur ansehen**. Löschen und Aufräumen sind Administratoren vorbehalten. Sehen Sie viele ungenutzte Pakete oder fehlt Speicherplatz, informieren Sie Ihren Administrator.

![Images auf dem Handy](screenshots/handbuch/16-handy-images.png)

## 9. Einstellungen, Über, Sprache

**Einstellungen**

![Einstellungen](screenshots/handbuch/09-einstellungen.png)

Hier (Registerkarte **Allgemein**) sehen Sie, als wer und wie (lokales Konto, SSO oder Verzeichnis) Sie angemeldet sind (wenn Ihr Unternehmen den Anzeigenamen mitliefert, zum Beispiel „Max Mustermann (MustermannM)“), **auf welche Rechner Sie zugreifen dürfen** (Ihre Gruppen) und wie oft PodmanManager die Rechner prüft. Ändern können Sie als Benutzer hier nichts, das ist dem Administrator vorbehalten („Nur Administratoren können das ändern“). Ihr **Passwort** ändern Sie nicht hier, sondern wie gewohnt im Firmennetz.

**Über**

![Über-Dialog](screenshots/handbuch/10-ueber.png)

Zeigt die **Versionsnummer** von PodmanManager und – falls aktiviert – ob eine neuere Version verfügbar ist. Hilfreich, wenn Sie dem Administrator ein Problem melden. Das Aktualisieren übernimmt der Administrator; für Sie gibt es dort keinen Knopf, stattdessen steht dort der Hinweis „Nur Administratoren können den Master aktualisieren.“

**Sprache**

Mit den **Flaggen** oben rechts wechseln Sie zwischen Englisch, Deutsch, Rumänisch und Spanisch. Ihre Wahl wird im Browser gemerkt. Eine automatische Übersetzung durch den Browser ist ausgeschaltet, damit Fachbegriffe korrekt bleiben.

## 10. Mit dem Smartphone

Auf dem Handy passt sich die Seite an: Tabellen werden zu **Karten**, und die Navigationsleiste verbirgt sich hinter einem **Menü-Knopf** mit drei Strichen oben rechts.

![Dashboard auf dem Handy](screenshots/handbuch/12-handy-dashboard.png)

1. Tippen Sie auf den **Menü-Knopf**. Die Liste mit Dashboard, Hosts, Container, Pods, Ressourcen, Einstellungen, Hilfe, Über, Abmelden und den Sprach-Flaggen klappt auf.
2. Tippen Sie auf einen Eintrag. Das Menü schließt sich von selbst. Ein weiterer Tipp auf den Knopf (jetzt ein **X**) schließt es ebenfalls.

![Menü auf dem Handy](screenshots/handbuch/13-handy-menue.png)

Die Spaltenüberschriften gibt es auf dem Handy nicht. Stattdessen steht über den Karten (sobald es mehr als eine gibt) ein Auswahlfeld **Sortieren nach** mit der Richtung (aufsteigend oder absteigend) und dem Knopf **Sortieren**; Ihre Filter bleiben dabei erhalten. Die Diagramme der Auslastung reagieren auf **Antippen**.

Die Knöpfe zum Starten, Stoppen und Neustarten finden Sie in jeder Karte:

![Container auf dem Handy](screenshots/handbuch/14-handy-container.png)

## 11. Was Sie nicht sehen und nicht ändern können

Das ist **Absicht** und dient der Sicherheit:

- Sie sehen nur Rechner Ihrer **Gruppen**.
- Einzelne Anwendungen können für Sie **ausgeblendet** sein. Pods, in denen eine ausgeblendete Anwendung steckt, sind ebenfalls nicht sichtbar.
- Sie können **keine Rechner hinzufügen, entfernen, prüfen oder deaktivieren**.
- Sie können **keine Einstellungen ändern** und keine Gruppen verwalten.
- Die **Logs von PodmanManager selbst** und der Hilfsprogramme sehen nur Administratoren.
- **Images, Netzwerke und Volumes löschen oder aufräumen** und PodmanManager **aktualisieren** können nur Administratoren. Ebenso das **Einrichten neuer Rechner**, das **Ändern ihrer Adresse** und das **Aktualisieren der Hilfsprogramme** (Agents).
- **Container und Pods löschen** dürfen nur Administratoren, und nur gestoppte ohne systemd.
- **Befehle in einem Container ausführen** dürfen nur Administratoren, und nur auf Rechnern, deren Agent das erlaubt.
- Anwendungen **anlegen** (Container und Pods) dürfen nur Administratoren. **Verändern** kann sie in PodmanManager niemand; Löschen können nur Administratoren und nur gestoppte Container und Pods ohne systemd, sonst gibt es nur Starten, Stoppen und Neustarten.

Fehlt Ihnen etwas davon, wenden Sie sich an Ihren Administrator.

## 12. Wenn etwas nicht klappt

| Problem | Was Sie tun können |
|---|---|
| Ich kann mich nicht anmelden | Benutzernamen und Passwort wie im Firmennetz verwenden, oder **Mit SSO anmelden** versuchen, falls vorhanden. Bei „Zu viele Fehlversuche“ eine Minute warten; nach vielen Fehlversuchen ist das Konto bis zu 15 Minuten gesperrt (ein Administrator kann es entsperren). Hilft das nicht: Administrator fragen, ob Ihr Konto freigeschaltet ist. |
| Ich sehe einen Rechner nicht, den ich erwarte | Er ist nicht für Ihre Gruppe freigegeben. Administrator bitten, Ihre Gruppe zu erweitern. Danach neu anmelden oder die Seite neu laden. |
| Ich sehe eine Anwendung nicht | Sie kann für Sie ausgeblendet sein. Wenden Sie sich an den Administrator. |
| Die Anzeige ist nicht aktuell | Seite neu laden (**F5**). Die Seiten aktualisieren sich nicht von selbst. |
| Ein Host steht auf **offline** | Der Rechner antwortet nicht. Kurz warten und neu laden. Bleibt es so: Administrator informieren (Rechnername nennen). Solange er offline ist, sind Start, Stopp und Neustart dort nicht möglich. |
| Ein Host steht auf **eingeschränkt** | Der Rechner ist erreichbar, aber die Anwendungs-Verwaltung dort hat ein Problem. Administrator informieren. |
| Rote Meldung nach Start/Stopp/Neustart, z. B. „Agent nicht erreichbar“ oder „Agent hat nicht rechtzeitig geantwortet“ | Der Rechner hat nicht reagiert. Etwas warten, Seite neu laden, den Zustand prüfen und es einmal erneut versuchen. Danach Administrator informieren und die Meldung im Wortlaut nennen. |
| „Container nicht gefunden“ | Die Anwendung wurde inzwischen entfernt oder ist für Sie nicht (mehr) sichtbar. Seite neu laden. |
| Beim **Speicher** steht ein orangefarbener Text | Der Rechner kann den Wert gerade nicht ermitteln. Ihre Anwendungen sind nicht betroffen. Administrator informieren und den Text weitergeben. |
| „Die Update-Prüfung ist deaktiviert“ im Dialog **Über** | Normal, wenn Ihr Netz abgeschottet ist. Kein Fehler. |
| Ich wurde plötzlich abgemeldet | Nach 8 Stunden ist das normal. Einfach neu anmelden. |

**Was Sie dem Administrator mitteilen sollten:** Wer Sie sind, was Sie versucht haben, den **Namen des Rechners** und der Anwendung, die **Uhrzeit** und die **Meldung im Wortlaut** (am besten als Bildschirmfoto). Die **Versionsnummer** finden Sie unter **Über**.

## 13. Kleines Wörterbuch

| Begriff | Bedeutung |
|---|---|
| **Host** | Ein Rechner (Server), auf dem Anwendungen laufen. |
| **Container** | Eine einzelne, abgeschottete Anwendung, zum Beispiel ein Webserver. |
| **Pod** | Eine Gruppe von Containern, die zusammengehören und gemeinsam gestartet oder gestoppt werden. |
| **Image** | Das „Programmpaket“, aus dem ein Container gestartet wird. Dasselbe Image kann mehrere Namen (Tags, z. B. `latest`) haben. |
| **Volume** | Ein Speicherbereich für Daten, die auch nach einem Neustart erhalten bleiben sollen (zum Beispiel Datenbankinhalte). |
| **Podman** | Die Software auf dem Rechner, die die Container betreibt. PodmanManager steuert sie. |
| **Agent** | Ein kleines Hilfsprogramm auf jedem Rechner, das PodmanManager mit diesem Rechner verbindet. „Agent-ID“ ist sein Name. |
| **Heartbeat** | Regelmäßige Lebenszeichen eines Rechners („Herzschlag“). Bleibt es aus, gilt der Rechner als offline. |
| **Logs** | Die Meldungen, die eine Anwendung selbst schreibt, eine Art Tagebuch. |
| **Status** | Zustand: *läuft*, *beendet/gestoppt*, *eingeschränkt* (nur ein Teil läuft), *online/offline*. |
| **UTC** | Weltzeit. Deutsche Ortszeit ist im Winter UTC+1 und im Sommer UTC+2. |
| **Gruppe** | Bestimmt, welche Rechner Sie sehen dürfen. Wird vom Administrator festgelegt. |
