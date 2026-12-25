// What the agent said while the conversation was rewound; the next message tells it again.
export const keptReply = (reply: string) =>
  `While the conversation was rewound, a background task finished and you said:\n${reply}`
