/**
 * Romanian. The staff language. Rule 20: no user-facing string lives anywhere
 * but a file like this one.
 *
 * Voice, carried over from the approved prototype: plain, calm, imperative.
 * It tells staff what to do next, especially when something has gone wrong.
 * It never apologises and it never uses an exclamation mark.
 *
 * On money: Romanian writes 14,50 lei with a comma. Formatting is handled by
 * formatLei(), not here.
 */

export const ro = {
  /* ---- sign in ---- */
  signIn: {
    title: 'Introduceți codul',
    hint: 'Codul dumneavoastră din 4 cifre',
    wrong: 'Codul nu este corect. Încercați din nou.',
    lockedFor: (minutes: number) =>
      `Prea multe încercări. Mai așteptați ${minutes} ${minutes === 1 ? 'minut' : 'minute'}.`,
    signOut: 'Ieșire',
    signedInAs: (name: string) => `Conectat: ${name}`,
  },

  /* ---- counter ---- */
  counter: {
    title: 'Casă',
    searchLabel: 'Caută în meniu',
    searchPlaceholder: 'Caută',
    categories: {
      favourites: 'Preferate',
      coffee: 'Cafea',
      tea: 'Ceai',
      cold: 'Reci',
      food: 'Mâncare',
    },
    soldOut: 'Stoc epuizat',
    priceFrom: 'de la',
    nothingMatches: 'Nimic din meniu nu se potrivește. Ștergeți căutarea pentru a vedea tot.',
    emptyCategory: 'Nimic aici încă.',
    addProduct: 'Adaugă produs',
    editMenu: 'Modifică meniul',
    doneEditing: 'Gata',
  },

  /* ---- the order panel ---- */
  order: {
    customerName: 'Numele clientului',
    empty: 'Atingeți o băutură pentru a începe comanda.',
    takeaway: 'La pachet',
    sitIn: 'Pe loc',
    repeatLast: 'Repetă ultima comandă',
    clear: 'Șterge comanda',
    pay: (amount: string) => `Încasează ${amount}`,
    nothingToPay: 'Nimic de încasat',
    viewOrder: (count: number, amount: string) => `Vezi comanda (${count}), ${amount}`,
    orderEmpty: 'Comanda este goală',
    backToMenu: 'Meniu',
    oneLess: (name: string) => `Unul mai puțin: ${name}`,
    oneMore: (name: string) => `Încă unul: ${name}`,
    change: (name: string, options: string) => `Modifică ${name}, ${options}`,
    removed: (name: string) => `${name} a fost șters`,
    cleared: 'Comanda a fost ștearsă',
    undo: 'Anulează',
    repeatedWithout: (names: string) => `Ultima comandă adăugată, fără ${names}`,
    repeatedNothing: (names: string) => `Nu s-a adăugat nimic. ${names} nu este disponibil`,
    repeated: 'Ultima comandă a fost adăugată',
    undoTooLate: 'Nu se mai poate anula. Comanda a fost deja încasată.',
    undoSuperseded: 'Nu se mai poate anula: linia a fost modificată între timp.',
  },

  /* ---- the options dialog ---- */
  options: {
    size: 'Mărime',
    milk: 'Lapte',
    extras: 'Extra, alegeți oricâte',
    included: 'inclus',
    note: 'Notă pentru barista',
    notePlaceholder: 'Foarte fierbinte',
    cancel: 'Renunță',
    add: (amount: string) => `Adaugă în comandă, ${amount}`,
    save: (amount: string) => `Salvează modificarea, ${amount}`,
  },

  /* ---- payment ---- */
  till: {
    toPay: 'De încasat',
    how: 'Cum plătește?',
    cash: 'Numerar',
    card: 'Card',
    tip: 'Bacșiș, doar dacă este oferit',
    noTip: 'Fără bacșiș',
    cashReceived: 'Numerar primit',
    exact: 'Exact',
    changeToGive: 'Rest de dat',
    stillToPay: 'Mai este de încasat',
    cardInstruction:
      'Introduceți suma pe terminalul de card, apoi confirmați aici după aprobare.',
    confirmCash: 'Am primit numerarul',
    confirmCard: 'Card aprobat',
    back: 'Înapoi',
    orderFor: (number: number, name: string, service: string) =>
      name ? `Comanda ${number} pentru ${name}, ${service}` : `Comanda ${number}, ${service}`,
    noTipAdded: 'Fără bacșiș',
    withTip: (total: string, tip: string) => `${total} comanda, ${tip} bacșiș`,
  },

  /* ---- the fiscal receipt ----
     Every message leads with the money being safe. Staff panic about having
     taken cash with no receipt, and a calm first clause is what stops a
     customer being charged twice. */
  receipt: {
    steps: {
      paid: 'Plata a fost încasată',
      sent: 'Trimis la casa de marcat',
      printed: 'Bonul a fost tipărit',
    },
    printing: 'Se tipărește bonul.',
    printed: 'Bonul a fost tipărit. Predați comanda.',
    nextCustomer: 'Următorul client',

    blocked:
      'Casa de marcat nu poate fi contactată. Plata este în siguranță și nu s-a trimis nimic. ' +
      'Verificați aparatul, apoi încercați din nou.',
    deviceBusy:
      'Casa de marcat are deja un bon deschis. Închideți-l pe aparat, apoi încercați din nou.',
    failed: (reason: string) =>
      `Bonul nu a fost emis: ${reason} Plata este în siguranță, deci nu încasați din nou.`,
    checking: 'Se verifică dacă bonul a fost deja emis. Nu încasați din nou.',
    needsHuman:
      'Plata este în siguranță, deci nu încasați din nou. Nu putem stabili dacă bonul a fost ' +
      'tipărit. Verificați casa de marcat și spuneți-ne ce vedeți.',
    needsHumanAsk: 'A ieșit bonul din aparat?',
    yesPrinted: 'Da, a ieșit',
    noPrinted: 'Nu, nu a ieșit',
    enterNumber: 'Numărul bonului de pe aparat',
    retry: 'Încearcă din nou',
    resumed: 'Această comandă a rămas neterminată. Plata a fost încasată, deci nu încasați din nou.',
  },

  /* ---- barista ---- */
  barista: {
    title: 'Barista',
    columns: { new: 'Nou', making: 'Se prepară', ready: 'Gata' },
    advance: { new: 'Începe prepararea', making: 'Marchează gata', ready: 'Predat' },
    empty: {
      new: 'Băuturile plătite apar aici.',
      making: 'Nu se prepară nimic.',
      ready: 'Nimic de predat.',
    },
    justNow: 'acum',
    minutes: (n: number) => `${n} min`,
    late: 'întârziat',
    newOrder: 'Comandă nouă',
    soundOn: 'Sunetul este pornit',
    soundOff: 'Pornește sunetul',
    soundUnavailable: 'Sunetul nu poate porni pe acest dispozitiv. Urmăriți ecranul.',
    collected: (who: string) => `${who} a fost predat`,
  },

  /* ---- connection ---- */
  link: {
    connecting: 'Se conectează la celelalte dispozitive.',
    live: 'Conectat.',
    slow: 'Niciun răspuns încă. Comenzile noi pot întârzia. Verificați cu casa.',
    lost: 'Conexiunea cu serverul magazinului s-a pierdut. Nu se poate încasa până revine.',
    retrying: 'Se reîncearcă conectarea.',
  },

  /* ---- shared ---- */
  common: {
    cancel: 'Renunță',
    close: 'Închide',
    tryAgain: 'Încearcă din nou',
    lei: 'lei',
    language: 'Limbă',
  },
} as const;

export type Strings = typeof ro;
