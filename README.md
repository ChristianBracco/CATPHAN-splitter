<div align="center">

# Catphan 700 Splitter

**Dalla scansione TC a spirale alle cinque immagini centrali per AutoQA**

![DICOM CT](https://img.shields.io/badge/DICOM-CT-075985?style=for-the-badge)
![Catphan 700](https://img.shields.io/badge/Catphan-700-0F766E?style=for-the-badge)
![Offline](https://img.shields.io/badge/Offline-JavaScript-4338CA?style=for-the-badge)
![Browser](https://img.shields.io/badge/Chrome-Edge-334155?style=for-the-badge)

[Avvio rapido](#avvio-rapido) · [Esempio](#esempio) · [Geometria](#geometria) · [Output](#output) · [Compatibilità](#compatibilit%C3%A0) · [Sviluppo](#sviluppo)

</div>

**Catphan 700 Splitter** è pensato per le acquisizioni TC a spirale (elicoidali) del fantoccio Catphan 700. L’app lavora sulle immagini assiali ricostruite ed esportate in formato DICOM.

Nella serie 201 il centro del modulo a basso contrasto cade sull’immagine **29**. Nella serie 301 cade sulla **25**. Entrambe hanno strati da **5 mm**. Come scegliere l’immagine giusta senza scorrere ogni serie?

Lo Splitter usa la posizione fisica delle immagini DICOM e la geometria del fantoccio. Mostra in anteprima la fetta più vicina al centro di ogni modulo, poi copia le immagini confermate in una cartella per serie. Un file `manifest.json` conserva la corrispondenza tra moduli e immagini.

| CTP682 | CTP714 | CTP515 | CTP721 | CTP712 |
|:---:|:---:|:---:|:---:|:---:|
| **0 mm** | **+40 mm** | **+80 mm** | **+120 mm** | **+160 mm** |
| Geometria | Alta risoluzione | Basso contrasto | Wave e bead | Uniformità |

> [!TIP]
> L’app funziona in locale, senza installazione, compilazione o CDN. Gli originali restano nella cartella sorgente. Puoi controllare la selezione prima di autorizzare la copia.

## Avvio rapido

Scarica il repository completo, estrai lo ZIP e apri [index.html](./index.html) con **Chrome o Edge**. Mantieni le cartelle `css/` e `js/` accanto al file HTML. Puoi anche servire la cartella su `localhost`.

1. **Scegli cartella DICOM** — Seleziona la cartella del fantoccio sul CD/DVD o sul disco locale. La scansione richiede solo la lettura. Lascia il CD inserito fino alla fine della copia.
   - **Scegli cartella di salvataggio** — Seleziona una cartella scrivibile e autorizza la scrittura. Il pulsante **Crea cartelle** si attiva quando la destinazione è selezionata e il piano contiene almeno un file senza errori.
2. **Impostazioni** — Per la prima prova attiva le miniature se vuoi controllare le immagini (disattivate inizialmente per ridurre le letture da CD), scegli la stima automatica di `z0` e imposta **Vicini per lato (N)** a **0**.
3. **Anteprima** — Controlla istanza, posizione, scostamento dal centro e avvisi. Deseleziona le serie o i singoli moduli che vuoi escludere.
4. **Crea cartelle** — Conferma la copia. Segui l’avanzamento e usa **Copia registro** per conservare il resoconto. **Annulla** interrompe il processo tra due file.

> [!IMPORTANT]
> Se la stima automatica fallisce, l’app segnala l’errore e usa **0 mm**. Prima della copia verifica il centro di CTP682 e, se necessario, inserisci il valore manuale. Un errore su `z0` sposta tutti e cinque i centri.

## Esempio

Il set di prova comprende quattro serie di immagini assiali ricostruite da acquisizioni a spirale. Ogni cella sotto il nome di un modulo riporta il valore DICOM `InstanceNumber` dell’immagine selezionata.

| Serie | Spessore | CTP682 | CTP714 | CTP515 | CTP721 | CTP712 |
|:------|---------:|-------:|-------:|-------:|-------:|-------:|
| 201 | 5 mm | 13 | 21 | **29** | 37 | 45 |
| 301 | 5 mm | 9 | 17 | **25** | 33 | 41 |
| 401 | 3 mm | 15 | 28 | **41** | 55 | 68 |
| 501 | 2 mm | 22 | 42 | **62** | 82 | 102 |

La serie **201** usa 318 mA, 450 mAs e pitch 0,297. Le altre tre usano 254 mA, 200 mAs e pitch 1,272. Per confrontare gli spessori a parità di questi parametri, deseleziona la 201 in anteprima.

**Risultato con N = 0** · Le tre serie selezionate producono **15 immagini DICOM e 3 manifest**. I numeri di istanza della tabella valgono solo per questo esempio.

## Geometria

Lo spessore di strato e la distanza tra i centri di due immagini consecutive possono differire. Per localizzare i moduli, lo Splitter usa le posizioni DICOM delle singole immagini.

L’app raggruppa le immagini per `SeriesInstanceUID`. Per ogni modulo cerca la fetta con posizione più vicina a **z₀ + Δz**, dove z₀ è il centro di CTP682 e Δz è la distanza nominale dal riferimento.

| Modulo | Δz | Dettagli da riconoscere in anteprima |
|---|---:|---|
| **CTP682** | 0 mm | Inserti per sensitometria, rampe per spessore di strato, bead per MTF |
| **CTP714** | 40 mm | Pattern ad alta risoluzione da 1 a 30 lp/cm |
| **CTP515** | 80 mm | Inserti a basso contrasto supra-slice e sub-slice |
| **CTP721** | 120 mm | Inserto wave e bead puntiformi |
| **CTP712** | 160 mm | Regione uniforme per numero CT, uniformità e rumore |

*Riferimento geometrico indicato nel progetto · Manuale Catphan 700, pag. 9. Spessore di ciascun modulo pari a 40 mm.*

<details>
<summary><strong>Come vengono stimati il centro e i limiti delle fette vicine?</strong></summary>

La stima automatica individua il passaggio aria–resina al bordo anteriore e corregge l’effetto di volume parziale sulla fetta di bordo. Il centro di CTP682 si trova 20 mm oltre quel bordo. Il metodo presuppone che la scansione inizi in aria dal lato CTP682. Con un orientamento diverso, controlla anche che i moduli seguano il verso crescente delle coordinate previsto dall’app.

Con **N da 1 a 10**, l’app aggiunge fino a N immagini per lato. Per mantenere lo strato entro il modulo, applica il vincolo seguente, con tutte le misure in millimetri.

$$
|z_{i} - z_{centro}| \leq 20 - \frac{s}{2}
$$

Con spessore *s* di 5 mm, la distanza massima ammessa dal centro è **17,5 mm**. Il numero di immagini effettivamente copiato può quindi essere inferiore a quello richiesto.

</details>

<details>
<summary><strong>Quali immagini vengono escluse?</strong></summary>

La selezione esclude scout e localizer, immagini secondarie o derivate, riepiloghi di dose, SR, immagini prive di posizione o pixel e duplicati con lo stesso `SOPInstanceUID`. L’ordinamento delle acquisizioni usa `AcquisitionNumber`, poi data e ora, infine `SeriesNumber`.

</details>

## Correzione visiva di CTP682

In anteprima ogni serie ha un cursore ordinato per coordinata z crescente. Trascinalo oppure usa le frecce o i pulsanti −1 e +1. Per confermare la fetta già mostrata senza spostarla, premi **Usa questa fetta**. Controlla che l’inserto sia centrato. Le altre miniature seguono le posizioni a +40, +80, +120 e +160 mm. Un centro fuori volume viene segnalato e non viene esportato.

Lo zero visivo della singola serie prevale sulle impostazioni generali fino a **Ripristina serie** o a una nuova scansione. Il manifest riporta `z0_method` uguale a `visual` e la posizione in `z0_mm`. Le immagini compresse richiedono un visualizzatore esterno per la verifica.

## Output

Ogni cartella di acquisizione contiene direttamente i DICOM e il relativo manifest. Ecco un esempio con nomi DICOM abbreviati per leggibilità.

```text
AutoQA_Input/
  Acq02_120kV_5p0mm_20261210_161844/
    manifest.json
    CT.301.9.dcm
    CT.301.17.dcm
    CT.301.25.dcm
    CT.301.33.dcm
    CT.301.41.dcm
```

Per risalire dal file al modulo, consulta queste sezioni di `manifest.json`.

| Campo | Informazioni |
|---|---|
| `modules` | Centro nominale, istanza centrale, posizione effettiva, scostamento, avvisi e file del modulo |
| `files` | Nome sorgente e destinazione, istanza, posizione e moduli associati |
| `errors` | Copie fallite o annullamento |

Il manifest registra anche versione del generatore, data di creazione, parametri di acquisizione, metodo di stima di `z0`, numero di vicini e modelli dei nomi.

<details>
<summary><strong>Personalizzare nomi e cartelle</strong></summary>

Modello di esempio per **Cartella serie** con relativo risultato.

```text
Acq{acq}_{kv}kV_{thk}mm_{date}_{time}
Acq02_120kV_5p0mm_20261210_161844
```

| Token | Origine | Esempio |
|---|---|---|
| `{acq}`, `{series}` | Numero acquisizione e serie | `02`, `301` |
| `{kv}`, `{ma}`, `{mas}` | Parametri del tubo | `120`, `254`, `200` |
| `{thk}` | Spessore in mm | `5p0` |
| `{date}`, `{time}` | Data e ora di acquisizione DICOM | `20261210`, `161844` |
| `{studydate}`, `{kernel}` | Data dello studio e kernel | `20261210`, `UB` |

- Lascia vuoto **Contenitore di output** per creare le cartelle direttamente nella cartella di salvataggio. Un token sconosciuto blocca la copia. **Ripristina predefiniti** recupera i modelli iniziali.
- I nomi delle cartelle ammettono lettere ASCII, cifre, trattini e underscore, fino a 64 caratteri. I nomi riservati Windows ricevono il prefisso `X_`.
- I DICOM conservano il nome originale. In caso di collisione l’app aggiunge `_02`, `_03` e così via, ignorando le differenze tra maiuscole e minuscole.
- L’app riutilizza il contenitore `AutoQA_Input` e lo esclude dalla scansione. Crea una nuova cartella per ogni acquisizione senza scrivere in quelle già presenti.

</details>

## Compatibilità

| Ambiente o formato | Comportamento |
|---|---|
| Chrome ed Edge desktop recenti | Accesso alle cartelle tramite File System Access API |
| Browser privi della funzione di selezione richiesta | Avviso e comandi disabilitati |
| TC a spirale · ricostruzioni assiali DICOM | Posizione da `ImagePositionPatient` o, in alternativa, `SliceLocation` |
| Implicit VR Little Endian, Explicit VR Little/Big Endian | Lettura delle intestazioni e supporto alle miniature |
| JPEG, JPEG 2000, RLE | Lettura delle intestazioni e copia. Impostare `z0` manualmente, miniature assenti |
| Deflate | Formato non supportato |

La struttura delle cartelle è una convenzione del progetto. Verifica l’importazione nella versione di [AutoQA](https://qabenchmark.com/) in uso. Lo Splitter prepara le immagini per l’analisi. La verifica della selezione e la valutazione dei controlli di qualità restano a carico dell’operatore.

> [!WARNING]
> **La copia conserva i metadati DICOM.** Anche il manifest contiene UID e nomi di file e cartelle. Tieni dati, output e registri fuori dal repository pubblico. Per segnalare problemi usa esempi sintetici o opportunamente anonimizzati.

## Sviluppo

| Percorso | Responsabilità |
|---|---|
| `index.html` · `css/style.css` | Interfaccia e stile |
| `js/dicom-parser.js` | Lettura DICOM e miniature |
| `js/catphan-core.js` | Raggruppamento, geometria, nomi, piano di copia e manifest |
| `js/fs-writer.js` | Scansione delle cartelle e scrittura su disco |
| `js/app.js` | Gestione dei comandi e dell’anteprima |

<details>
<summary><strong>Verifiche con Python, Bun e Chrome headless</strong></summary>

Dalla directory che contiene `catphan_splitter/`, con i dati di prova disponibili, esegui i comandi seguenti. Adegua il percorso se la cartella ha un nome diverso.

```sh
python catphan_splitter/tests/ref_dump.py
bun run catphan_splitter/tests/verify.mjs
bun run catphan_splitter/tests/ui-harness.mjs
```

1. **Riferimento indipendente** — `ref_dump.py` usa Python e pydicom per leggere i dati di confronto.
2. **Selezione** — `verify.mjs` usa Bun e i DICOM di prova per verificare il piano e simulare la copia.
3. **Interfaccia** — `ui-harness.mjs` usa Chrome headless con la File System Access API simulata da `ui-mock.js`.

Per verificare la scrittura reale, usa una copia di prova in Chrome o Edge. Ripeti l’esportazione due volte e controlla che la seconda cartella abbia un suffisso, che la prima sia intatta e che i file corrispondano al manifest.

</details>

---

<div align="center">

**Catphan 700 Splitter** · Fisica medica · Controlli di qualità in TC

</div>
