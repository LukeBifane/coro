# Coro

La stessa musica su casse Bluetooth di marche diverse: un telefono per ogni cassa, Android e iPhone insieme.

## Creare le app senza Mac

1. Su GitHub crea un repository **pubblico** e caricaci tutto il contenuto di questa cartella, compresa `.github`. Il ramo deve chiamarsi `main`.
2. Apri la scheda **Actions** e aspetta che «Crea le app» finisca. L'app per iPhone si crea solo premendo **Run workflow**.
3. In **Releases** trovi `Coro.apk` e `Coro.ipa`.

**Android:** apri `Coro.apk` sul telefono e consenti l'installazione. Le versioni nuove si installano sopra la vecchia (dalla 2.0 in poi).

**iPhone:** collega l'iPhone a un PC o Mac e installa `Coro.ipa` con Sideloadly e il tuo Apple ID. Con un Apple ID gratuito l'app dura 7 giorni, poi va reinstallata.

## Versione web (senza installare niente)

1. In **Settings > Pages** scegli come Source **GitHub Actions**.
2. In **Actions** apri «Pubblica la versione web» e premi **Run workflow**.
3. Apri l'indirizzo che compare. Funziona da Safari e da Chrome, insieme alle app.

## Fare la festa

1. Collega ogni telefono alla sua cassa dal Bluetooth, e tutti i telefoni allo stesso Wi-Fi. Se il Wi-Fi blocca i collegamenti tra telefoni, chi crea la festa accende l'hotspot e gli altri si collegano a quello.
2. Un telefono Android tocca **Crea la festa** e poi **Invita**. Gli altri inquadrano il QR ed entrano dal browser, oppure scrivono il codice nell'app o sul sito.
3. Tocca **Allinea**. Se una cassa è in ritardo, toccala e scegli **Prima** finché si sente un colpo solo.
4. Tocca **Fine** e scegli la musica:
   - **I miei brani**: file audio salvati sul telefono.
   - **Da un'app** (Android 10 o successivo): va in diretta ciò che suona Spotify, YouTube Music e simili. Alcune app bloccano la cattura. Per far suonare anche la cassa di chi trasmette, dopo l'avvio della diretta chiudi e riapri l'app di musica.

**Schermo spento.** Sull'app Android la musica continua anche a schermo spento. Fa eccezione chi trasmette da Spotify: da Android 15 bloccare il telefono chiude la cattura, quindi va messo a faccia in giù o in tasca (lo schermo si spegne da solo). Su iPhone usa **Schermo nero**. Se cambi cassa, rifai l'allineamento.

## Come funziona

- `LanServer.java`: il telefono che crea la festa fa da server nel Wi-Fi (porta 8787). Il codice contiene il suo indirizzo. Non passa nulla da internet, e i dati nel Wi-Fi non sono cifrati.
- `SessionMuter.java`: zittisce l'app di musica sul telefono che trasmette, così Coro può risuonarla a tempo.
- `src/lan.js`, `src/party.js`: rete, orologi, brani. Le feste create da iPhone o dal sito usano WebRTC e il server pubblico PeerJS.
- `src/engine.js`: suona al momento giusto e corregge le derive.
- `OpusEncoder.java`, `src/opus.js`: comprimono la diretta, dopo aver verificato che il risultato sia fedele.
- `PartyService.java`: tiene viva la festa a schermo spento.
- `src/field.js`: le onde animate. `src/main.js`: schermate.

Per lavorarci dal computer: `npm install`, `npm run dev`. Per aprire i progetti nativi: `npm run sync`, poi `npx cap open android` o `npx cap open ios`.
