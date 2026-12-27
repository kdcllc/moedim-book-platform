interface PageImage {
  /** Picture file, e.g. "images/p12.jpg". */
  file: string;
  alt: string;
  /** Ids from Book.cast whose descriptions are added to the image prompt. */
  cast?: string[];
  /** The scene to draw. Used by the admin book engine, not by the app. */
  prompt?: string;
  /** Fingerprint of the page's words the scene was written for (the admin book engine). */
  forText?: string;
}

interface ColoringPage {
  /** Black-and-white line art, e.g. "coloring/p12.png". */
  file: string;
  /** Optional scene for the coloring page; the picture's scene is used when this is missing. */
  prompt?: string;
}

export interface Page {
  number: number;
  title: string;
  /** The story text, one entry per paragraph. */
  text: string[];
  /** Questions to talk about (the Q&A page). */
  questions?: string[];
  references?: string[];
  image: PageImage;
  coloring?: ColoringPage;
  /** Family order books only: the picture hides a little mouse; `hint` says where (not read aloud). */
  hiddenMouse?: HiddenMouse;
}

/** Where the hidden mouse is on a family picture (`hint`, at most 160 characters) and what it is called (`name`, at most 40; the reader says "Maccabee mouse" without it). */
interface HiddenMouse {
  hint: string;
  name?: string;
}

export interface GlossaryEntry {
  term: string;
  definition: string;
}

interface BibleVersion {
  /** bible.com version number, e.g. 314 for the Tree of Life Version. */
  id: number;
  /** bible.com version code, e.g. "TLV". */
  abbr: string;
}

/** Which online Bible the "Read it yourself" links open. */
export interface LinkSettings {
  bible?: BibleVersion;
  /** Version used for 1 and 2 Maccabees (must include the Apocrypha). */
  apocrypha?: BibleVersion;
}

interface SourceLink {
  label: string;
  url: string;
}

interface Publisher {
  name: string;
  /** https link to the publisher's site. */
  url: string;
}

/** One person of a family book order (no photos or appearance text). */
interface PersonalizationPerson {
  id: string;
  name: string;
  role: string;
  ageGroup: string;
  mode: "reference" | "described";
}

/** Present only in a family order book: who the book was made for and who appears on which page. */
interface Personalization {
  orderId: string;
  /** The stored book whose pictures this book takes for pages without their own (Hanukkah when missing). */
  baseBook?: string;
  foundationVersion: string;
  createdAt: string;
  titleLine?: string;
  dedication?: string;
  people: PersonalizationPerson[];
  pages: { number: number; members: string[] }[];
}

/** The facts a family book of this book is drawn from (scripts/family/profile.mjs); never read by the reader. */
interface FamilyProfile {
  setting: string;
  clothing: string;
  /** Cast ids shown with a face. */
  heroes: string[];
  notes: string[];
  mouse: { name: string; look: string };
}

export interface Book {
  title: string;
  subtitle?: string;
  /** The book's own version (x.y.z), set when it is published; shown to readers. */
  version?: string;
  /** Who publishes the book; shown on the cover and in the contents drawer. */
  publisher?: Publisher;
  language?: string;
  /** Show the short page titles above the story text (default true). */
  showPageTitles?: boolean;
  /** Used by the admin book engine only. */
  imageStyle?: string;
  coloringStyle?: string;
  /** Rules for the chat model that writes picture scenes (the admin book engine only). */
  promptRules?: string[];
  cast?: Record<string, string>;
  glossary?: GlossaryEntry[];
  links?: LinkSettings;
  /** Whole books to read online, listed in the contents drawer. */
  sources?: SourceLink[];
  pages: Page[];
  /** Optional: the book's family profile (stored books that can be made into family books; absent in order books). */
  family?: FamilyProfile;
  /** Optional: extra picture checks the book opts into (admin Books view). */
  checks?: {
    /** Count the Temple lampstand's seven branches and keep the lampstand rules in family prompts and checks. */
    lampstand?: boolean;
  };
  /** Set only in a family order book (scripts/family/order.mjs). */
  personalization?: Personalization;
}
