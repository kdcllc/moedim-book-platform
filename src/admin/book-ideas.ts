// "Start from an idea" for a new book: a neutral topic and the passages to follow. No Scripture is quoted; the writer
// follows the passages. Pure data.
export interface BookIdea {
  name: string;
  topic: string;
  passages: string;
}

export const BOOK_IDEAS: BookIdea[] = [
  {
    name: "Purim",
    topic: "How Queen Esther and her cousin Mordecai help save their people from a plan to harm them.",
    passages: "Esther 1-10",
  },
  {
    name: "Passover",
    topic: "How God sets His people free from slavery in Egypt and leads them out.",
    passages: "Exodus 1-15",
  },
  {
    name: "Shavuot",
    topic: "God gives His teaching at Mount Sinai, and Ruth stays faithful to Naomi at the time of harvest.",
    passages: "Exodus 19-20; Ruth",
  },
  {
    name: "Sukkot",
    topic: "Why God's people live in booths for a week, and how the feast reminds them that He cares for them.",
    passages: "Leviticus 23:33-43",
  },
];
