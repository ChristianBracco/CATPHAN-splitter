# Catphan 700 Splitter

Pagina HTML/JavaScript offline (nessuna installazione, nessuna CDN, nessun build) che prepara l'input per AutoQA a partire da una cartella di DICOM CT del fantoccio Catphan 700. Per ogni acquisizione assiale seleziona la sola fetta centrale di ciascun modulo da analizzare e la **copia** in una cartella per serie (nessuna sottocartella per modulo).

Gli originali non vengono mai modificati, spostati o cancellati: l'app crea solo cartelle e file nuovi e non sovrascrive nulla.

## Uso

1. Aprire `index.html` con **Google Chrome** o **Microsoft Edge** recenti (doppio clic, `file://`, oppure da `http://localhost`). Altri browser (Firefox, Safari) non supportano la File System Access API: la pagina lo segnala e disabilita i pulsanti.
2. **Scegli cartella DICOM**: selezionare la cartella con i DICOM e concedere il permesso di modifica. L'app legge solo le intestazioni (e i pixel di poche fette per la stima di z0 e per le miniature).
3. Controllare le **Impostazioni** e l'**Anteprima**: per ogni acquisizione e modulo la tabella mostra istanze, posizioni z, scostamento dalla posizione nominale, cartella di destinazione e avvisi. Le caselle permettono di escludere acquisizioni o singoli moduli.
4. **Crea cartelle**: dopo la conferma le fette vengono copiate, con barra di avanzamento e registro. Il pulsante Annulla ferma la copia tra un file e l'altro.

## Cosa viene selezionato

Distanze dal centro del modulo CTP682 (manuale Catphan 700, pag. 9). Ogni modulo e' spesso 40 mm.

| Modulo | Contenuto | Distanza da CTP682 |
|---|---|---|
| CTP682 | Geometria, sensitometria, spessore di strato (rampe), bead MTF | 0 mm |
| CTP714 | Alta risoluzione 1-30 lp/cm | 40 mm |
| CTP515 | Basso contrasto (supra-slice e sub-slice) | 80 mm |
| CTP721 | Inserto "wave" + bead puntiformi | 120 mm |
| CTP712 | Uniformita', CT number, rumore | 160 mm |

Fette centrali risultanti su questi dati (InstanceNumber):

| Serie | CTP682 | CTP714 | CTP515 | CTP721 | CTP712 |
|---|---|---|---|---|---|
| 201 | 13 | 21 | 29 | 37 | 45 |
| 301 | 9 | 17 | 25 | 33 | 41 |
| 401 | 15 | 28 | 41 | 55 | 68 |
| 501 | 22 | 42 | 62 | 82 | 102 |

- **z0** (centro di CTP682): stimato automaticamente dal bordo anteriore del fantoccio (passaggio aria -> resina a z0 - 20 mm, con correzione di volume parziale sulla fetta di bordo). Se la stima non riesce si usa 0 con avviso. Si puo' inserire un valore manuale.
- **Fetta centrale** di ogni modulo = fetta con z piu' vicina a z0 + distanza. Di default (**N vicini = 0**) si copia solo quella: 5 fette per serie. Con N > 0 si aggiungono N fette per lato, senza uscire dalla finestra del modulo (|z - centro| <= 20 mm - spessore/2).
- **Esclusi**: localizer/scout, immagini secondarie/derivate (Exam Summary, dose), SR, file senza posizione o senza pixel, duplicati (stesso SOPInstanceUID).
- **Acquisizione** = una serie (SeriesInstanceUID). Ordine e numero `Acq01..` da AcquisitionNumber (poi data/ora, poi SeriesNumber).

### Dati di questa cartella: 4 serie assiali, non 3

La richiesta parlava di tre acquisizioni, ma la cartella contiene **quattro** serie CT assiali:

| Acq | Serie | Spessore | mA / mAs | Pitch | Note |
|---|---|---|---|---|---|
| 01 | 201 | 5 mm | 318 / 450 | 0.297 | tecnica diversa (dose maggiore), badge "tecnica diversa" |
| 02 | 301 | 5 mm | 254 / 200 | 1.272 | |
| 03 | 401 | 3 mm | 254 / 200 | 1.272 | |
| 04 | 501 | 2 mm | 254 / 200 | 1.272 | |

Le serie 301/401/501 hanno la stessa tecnica e differiscono solo per lo spessore: sono con ogni probabilita' le "tre acquisizioni". L'app le mostra tutte e quattro, spuntate; togliere la spunta alla 201 se non serve.

## Convenzione dei nomi

**Nessuna convenzione ufficiale per le cartelle di input di AutoQA e' stata trovata: quella che segue e' una scelta nostra.** Le fonti consultate descrivono il caricamento di una cartella (o di uno zip) di DICOM di una serie, senza nomi di sottocartelle prescritti:

- AutoQA Plus (QA Benchmark): <https://qabenchmark.com/> e la scheda del distributore <https://peomedical.com/fr/actualites/logiciel-danalyse-autoqa-plus-pour-votre-fantome-catphan-disponible-chez-peo> (nessun dettaglio sulla struttura delle cartelle)
- pylinac, modulo CBCT/CatPhan 700: <https://pylinac.readthedocs.io/en/latest/cbct.html> (carica una cartella o uno zip di DICOM)

Struttura predefinita:

```
<cartella scelta>/
  AutoQA_Input/
    Acq02_120kV_5p0mm_20261210_161844/
      manifest.json
      HS134771.CT.PT_QA_Axial_Hea.301.9....dcm    (CTP682)
      HS134771.CT.PT_QA_Axial_Hea.301.17....dcm   (CTP714)
      HS134771.CT.PT_QA_Axial_Hea.301.25....dcm   (CTP515)
      HS134771.CT.PT_QA_Axial_Hea.301.33....dcm   (CTP721)
      HS134771.CT.PT_QA_Axial_Hea.301.41....dcm   (CTP712)
```

Il modulo di ogni file e' indicato nell'anteprima, nel registro e nel `manifest.json`.

Nomi generati con i dati di questa cartella: `Acq01_120kV_5p0mm_20261210_161542`, `Acq02_120kV_5p0mm_20261210_161844`, `Acq03_120kV_3p0mm_20261210_162056`, `Acq04_120kV_2p0mm_20261210_162216`.

Regole:

- Solo `A-Z a-z 0-9 _ -`, nessuno spazio, massimo 64 caratteri per nome; diacritici rimossi, altri caratteri sostituiti da `_`; il punto decimale diventa `p` (5.0 mm -> `5p0`); nomi riservati Windows (CON, NUL, COM1...) prefissati con `X_`.
- Numeri a larghezza fissa (`Acq01`), data `YYYYMMDD`, ora `HHMMSS`: l'ordine alfabetico coincide con quello di acquisizione.
- Data e ora vengono dai tag DICOM (AcquisitionDate/Time), non dal nome dei file (che contiene la data di esportazione, 2026.12.15).
- Lo spessore e' nel nome perche' le acquisizioni 02-04 differiscono solo per quello.
- I file copiati mantengono il nome originale (tracciabilita').
- Collisioni: se una cartella o un file con lo stesso nome esiste gia' (confronto senza distinzione maiuscole/minuscole, come Windows) si aggiunge `_02`, `_03`, ... Non si scrive mai dentro cartelle acquisizione gia' esistenti. Il contenitore `AutoQA_Input` viene riusato se c'e' gia', e viene escluso dalla scansione.

Modelli configurabili nell'interfaccia (token sconosciuto = errore visibile, copia disabilitata):

| Token | Significato | Esempio |
|---|---|---|
| `{acq}` | numero acquisizione, 2 cifre | `02` |
| `{series}` | SeriesNumber, 3 cifre | `301` |
| `{kv}` `{ma}` `{mas}` | kVp, mA, mAs | `120` `254` `200` |
| `{thk}` | spessore | `5p0` |
| `{date}` `{time}` | AcquisitionDate, AcquisitionTime | `20261210` `161844` |
| `{studydate}` `{kernel}` | StudyDate, kernel | `20261210` `UB` |

Il campo "Contenitore di output" vuoto crea le cartelle acquisizione direttamente nella cartella scelta.

## manifest.json

Uno per cartella acquisizione, JSON solo ASCII: generatore e versione, data di creazione, nome della cartella sorgente, dati dell'acquisizione (serie, UID, data/ora, kV, mA, mAs, pitch, spessore, kernel, protocollo, numero fette), modelli dei nomi, z0 e metodo, N vicini; `modules` (per ogni modulo: z nominale, istanza e z della fetta centrale, scostamento, avvisi, nomi dei file copiati) e `files` (per ogni file: nome destinazione, nome sorgente, istanza, z, moduli). Il campo `errors` elenca eventuali copie fallite o l'annullamento.

## File

```
index.html            interfaccia
css/style.css
js/dicom-parser.js    lettura intestazioni DICOM (Implicit VR LE, Explicit VR LE/BE), miniature
js/catphan-core.js    logica pura: raggruppamento, moduli, nomi, piano, manifest (usabile anche da bun)
js/fs-writer.js       File System Access API: scelta cartella, scansione, creazione cartelle, copia
js/app.js             interfaccia
tests/verify.mjs      verifica con bun sui DICOM reali (copia simulata in %TEMP%\catphan_verify)
tests/ref_dump.py     riferimento indipendente con pydicom
tests/ui-harness.mjs  test dell'interfaccia in Chrome headless con File System Access API simulata
tests/ui-mock.js      API simulata usata da ui-harness.mjs
```

Test:

```
python catphan_splitter/tests/ref_dump.py
bun run catphan_splitter/tests/verify.mjs
bun run catphan_splitter/tests/ui-harness.mjs
```

## Limiti

- Solo CT assiale; la posizione e' presa da ImagePositionPatient (lungo la normale se l'orientamento non e' assiale) o SliceLocation.
- Sintassi di trasferimento compresse (JPEG, JPEG 2000, RLE): si leggono le intestazioni e si copiano i file, ma niente miniature e niente stima automatica di z0 (si usa 0 o il valore manuale). Deflate non e' supportato.
- La stima di z0 presuppone che lo scan inizi in aria prima del fantoccio, con CTP682 come primo modulo (fantoccio entrato dal lato CTP682). In caso diverso inserire z0 a mano e controllare l'anteprima.
- La scrittura reale su disco tramite File System Access API e' verificabile solo usando l'app in Chrome/Edge: i test automatici usano una simulazione in memoria.
