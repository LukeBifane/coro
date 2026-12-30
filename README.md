# Coro

La stessa musica su casse Bluetooth di marche diverse: un telefono per ogni cassa, Android e iPhone insieme.

## Creare le app senza Mac

1. Su GitHub crea un repository **pubblico** e caricaci tutto il contenuto di questa cartella, compresa `.github`. Il ramo deve chiamarsi `main`.
2. Apri la scheda **Actions** e aspetta che «Crea le app» finisca.
3. In **Releases** trovi `Coro.apk` e `Coro.ipa`.

**Android:** apri `Coro.apk` sul telefono e consenti l'installazione. Se installi una versione nuova, prima togli la vecchia.

**iPhone:** collega l'iPhone a un PC o Mac e installa `Coro.ipa` con Sideloadly e il tuo Apple ID. Con un Apple ID gratuito l'app dura 7 giorni, poi va reinstallata.

## Versione web (senza installare niente)

1. In **Settings > Pages** scegli come Source **GitHub Actions**.
2. In **Actions** apri «Pubblica la versione web» e premi **Run workflow**.
3. Apri l'indirizzo che compare. Funziona da Safari e da Chrome, insieme alle app.

## Fare la festa

1. Collega ogni telefono alla sua cassa dal Bluetooth, e tutti i telefoni allo stesso Wi-Fi.
2. Uno tocca **Crea la festa**, gli altri scrivono il codice e toccano **Entra**.
3. Chi ha creato la festa tocca **Allinea** e regola **Anticipo** finché si sente un colpo solo.
4. Tocca **Fine**, aggiungi i brani e premi play.

Tieni l'app aperta e lo schermo acceso. Se cambi cassa, rifai l'allineamento.

## Come funziona

- `src/engine.js`: suona il brano al momento giusto e corregge le derive.
- `src/party.js`: collega i telefoni, confronta gli orologi, invia i brani.
- `src/main.js`: schermate.

I telefoni si trovano tramite il server pubblico gratuito di PeerJS, quindi serve internet. Audio e comandi viaggiano cifrati e diretti tra i telefoni; se la rete lo impedisce, passano da un server ponte.

Per lavorarci dal computer: `npm install`, `npm run dev`. Per aprire i progetti nativi: `npm run sync`, poi `npx cap open android` o `npx cap open ios`.
