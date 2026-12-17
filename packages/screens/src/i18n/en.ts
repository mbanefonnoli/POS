/**
 * English, the second staff language. Typed against `Strings`, so a key added
 * to Romanian and forgotten here is a compile error rather than a blank label
 * discovered at the counter.
 *
 * Much of this is the prototype's own wording, which is the voice both
 * languages are matched to.
 */

import type { Strings } from './ro.js';

export const en: Strings = {
  signIn: {
    title: 'Enter your PIN',
    hint: 'Your 4-digit PIN',
    wrong: 'That PIN is not right. Try again.',
    lockedFor: (minutes: number) =>
      `Too many tries. Wait ${minutes} more ${minutes === 1 ? 'minute' : 'minutes'}.`,
    signOut: 'Sign out',
    signedInAs: (name: string) => `Signed in: ${name}`,
  },

  counter: {
    title: 'Counter',
    searchLabel: 'Search the menu',
    searchPlaceholder: 'Search',
    categories: {
      favourites: 'Favourites',
      coffee: 'Coffee',
      tea: 'Tea',
      cold: 'Cold',
      food: 'Food',
    },
    soldOut: 'Sold out',
    priceFrom: 'from',
    nothingMatches: 'Nothing on the menu matches. Clear the search to see everything.',
    emptyCategory: 'Nothing here yet.',
    addProduct: 'Add product',
    editMenu: 'Edit menu',
    doneEditing: 'Done editing',
  },

  order: {
    customerName: 'Customer name',
    empty: 'Tap a drink to start the order.',
    takeaway: 'Takeaway',
    sitIn: 'Sit in',
    repeatLast: 'Repeat last order',
    clear: 'Clear order',
    pay: (amount: string) => `Pay ${amount}`,
    nothingToPay: 'Nothing to pay yet',
    viewOrder: (count: number, amount: string) => `View order (${count}), ${amount}`,
    orderEmpty: 'Order is empty',
    backToMenu: 'Menu',
    oneLess: (name: string) => `One less ${name}`,
    oneMore: (name: string) => `One more ${name}`,
    change: (name: string, options: string) => `Change ${name}, ${options}`,
    removed: (name: string) => `${name} removed`,
    cleared: 'Order cleared',
    undo: 'Undo',
    repeatedWithout: (names: string) => `Last order added, without ${names}`,
    repeatedNothing: (names: string) => `Nothing added. ${names} not available`,
    repeated: 'Last order added',
    undoTooLate: 'Too late to undo. This order has already been paid.',
    undoSuperseded: 'Cannot undo: that line has been changed since.',
  },

  options: {
    size: 'Size',
    milk: 'Milk',
    extras: 'Extras, choose any',
    included: 'included',
    note: 'Note for the barista',
    notePlaceholder: 'Extra hot',
    cancel: 'Cancel',
    add: (amount: string) => `Add to order, ${amount}`,
    save: (amount: string) => `Save change, ${amount}`,
  },

  till: {
    toPay: 'To pay',
    how: 'How are they paying?',
    cash: 'Cash',
    card: 'Card',
    tip: 'Tip, only if offered',
    noTip: 'No tip',
    cashReceived: 'Cash received',
    exact: 'Exact',
    changeToGive: 'Change to give',
    stillToPay: 'Still to pay',
    cardInstruction:
      'Enter the amount on the card terminal, then confirm here once it is approved.',
    confirmCash: 'Cash received',
    confirmCard: 'Card approved',
    back: 'Back',
    orderFor: (number: number, name: string, service: string) =>
      name ? `Order ${number} for ${name}, ${service}` : `Order ${number}, ${service}`,
    noTipAdded: 'No tip added',
    withTip: (total: string, tip: string) => `${total} order, ${tip} tip`,
  },

  receipt: {
    steps: {
      paid: 'Payment taken',
      sent: 'Sent to fiscal device',
      printed: 'Receipt printed',
    },
    printing: 'Printing the receipt.',
    printed: 'Receipt printed. Hand over the order.',
    nextCustomer: 'Next customer',

    blocked:
      'The fiscal device cannot be reached. The payment is safe and nothing has been sent. ' +
      'Check the device, then try again.',
    deviceBusy:
      'A receipt is already open on the fiscal device. Close it on the device, then try again.',
    failed: (reason: string) =>
      `The receipt was not issued: ${reason} The payment is safe, so do not charge again.`,
    checking: 'Checking whether the receipt was already issued. Do not charge again.',
    needsHuman:
      'The payment is safe, so do not charge again. We cannot tell whether the receipt printed. ' +
      'Check the fiscal device and tell us what you see.',
    needsHumanAsk: 'Did a receipt come out of the device?',
    yesPrinted: 'Yes, it printed',
    noPrinted: 'No, nothing printed',
    enterNumber: 'The receipt number shown on the device',
    retry: 'Try again',
    resumed: 'This order was left unfinished. The payment was taken, so do not charge again.',
  },

  barista: {
    title: 'Barista',
    columns: { new: 'New', making: 'Making', ready: 'Ready' },
    advance: { new: 'Start making', making: 'Mark ready', ready: 'Collected' },
    empty: {
      new: 'Paid drinks from the counter appear here.',
      making: 'Nothing is being made.',
      ready: 'Nothing is waiting to be collected.',
    },
    justNow: 'just now',
    minutes: (n: number) => `${n} min`,
    late: 'late',
    newOrder: 'New drinks order',
    soundOn: 'Sound is on',
    soundOff: 'Turn sound on',
    soundUnavailable: 'Sound cannot start on this device. Watch the screen.',
    collected: (who: string) => `${who} collected`,
  },

  link: {
    connecting: 'Connecting to the other devices.',
    live: 'Connected.',
    slow: 'No answer yet. New orders may be late, so check with the counter.',
    lost: 'Lost the connection to the shop computer. You cannot take payment until it is back.',
    retrying: 'Trying to reconnect.',
  },

  common: {
    cancel: 'Cancel',
    close: 'Close',
    tryAgain: 'Try again',
    lei: 'lei',
    language: 'Language',
  },
};
