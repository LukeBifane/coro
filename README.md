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

1. Collega ogni telefono alla sua cassa dal Bluetooth, e tutti i telefoni allo stesso Wi-Fi.
2. Uno tocca **Crea la festa** e poi **Invita**: gli altri inquadrano il QR ed entrano dal browser, oppure scrivono il codice nell'app.
3. Chi ha creato la festa tocca **Allinea**. Se una cassa è in ritardo, la tocca e sceglie **Prima** finché si sente un colpo solo.
4. Tocca **Fine** e scegli la musica:
   - **I miei brani**: file audio salvati sul telefono. Suonano anche sulla cassa di chi ha creato la festa.
   - **Da un'app** (solo Android 10 o successivo): va in diretta ciò che suona Spotify, YouTube Music e simili. Il telefono che trasmette resta muto, quindi ogni cassa va collegata a un altro telefono. Alcune app, come SoundCloud, bloccano la cattura.

Tieni l'app aperta e lo schermo acceso. Se cambi cassa, rifai l'allineamento.

## Come funziona

- `src/engine.js`: suona il brano al momento giusto e corregge le derive.
- `src/party.js`: collega i telefoni, confronta gli orologi, invia i brani.
- `src/live.js` e `android/.../LiveAudio*.java`: diretta da altre app.
- `src/field.js`: onde animate.
- `src/main.js`: schermate.

I telefoni si trovano tramite il server pubblico gratuito di PeerJS, quindi serve internet. Audio e comandi viaggiano cifrati e diretti tra i telefoni; se la rete lo impedisce, passano da un server ponte.

Per lavorarci dal computer: `npm install`, `npm run dev`. Per aprire i progetti nativi: `npm run sync`, poi `npx cap open android` o `npx cap open ios`.
