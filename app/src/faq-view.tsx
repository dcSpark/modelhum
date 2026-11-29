import { useState } from "react";
import faq from "./faq.md" with { type: "text" };
import { FeedbackOffer } from "./feedback-view.tsx";
import { type Block, blocksOf, BlockView } from "./markdown-view.tsx";
import { Card, Drawn, Page } from "./ui.tsx";
import "./faq.css";

interface Question {
  question: string;
  answer: Block[];
}

interface Group {
  title: string;
  questions: Question[];
}

/** faq.md: its title, its groups of questions (##), and each question (###) with the text that answers it. */
function faqOf(markdown: string): { title: string; groups: Group[] } {
  let title = "";
  const groups: Group[] = [];
  for (const block of blocksOf(markdown)) {
    if (block.kind !== "heading") groups.at(-1)?.questions.at(-1)?.answer.push(block);
    else if (block.level === 1) title = block.text;
    else if (block.level === 2) groups.push({ title: block.text, questions: [] });
    else groups.at(-1)?.questions.push({ question: block.text, answer: [] });
  }
  return { title, groups };
}

const FAQ = faqOf(faq);

export function Faq() {
  return (
    <Page title={FAQ.title}>
      {FAQ.groups.map((group) => (
        <section key={group.title} className="faq-group column">
          <h2 className="group-title display">{group.title}</h2>
          <Card rows>
            {group.questions.map((question) => (
              <QuestionRow key={question.question} {...question} />
            ))}
          </Card>
        </section>
      ))}
      <section className="faq-group column">
        <h2 className="group-title display">Feedback</h2>
        <Card>
          <FeedbackOffer lead="Is your question not here? Write to the makers of Modelhum." />
        </Card>
      </section>
    </Page>
  );
}

/** A question, which opens to its answer when pressed. */
function QuestionRow({ question, answer }: Question) {
  const [open, setOpen] = useState(false);
  return (
    <div className="faq-question">
      <button type="button" className="faq-toggle row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="label fill">{question}</span>
        <span className={`tertiary chevron ${open ? "open" : ""}`}>
          <Drawn name="chevron" size={12} weight={2.2} />
        </span>
      </button>
      {open && (
        <div className="faq-answer markdown column secondary">
          {answer.map((block, i) => (
            <BlockView key={i} block={block} />
          ))}
        </div>
      )}
    </div>
  );
}
