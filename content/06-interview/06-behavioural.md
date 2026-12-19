---
id: int-behavioural
title: "Behavioural interviews: STAR stories from your projects"
week: 14
minutes: 120
type: interview
---
Behavioural rounds decide more offers than people think. Two candidates with similar technical scores are separated by how they talk about collaboration, mistakes and ownership. The good news: your projects and the capstone sprint give you real stories. You just need to shape them.

## The STAR format

| Part | Share of the answer | Content |
|---|---|---|
| **S**ituation | 10% | Context in one or two sentences |
| **T**ask | 10% | Your responsibility or goal |
| **A**ction | 60% | What **you** did, step by step, with your reasoning |
| **R**esult | 20% | The outcome with numbers, plus what you learned |

Keep answers to **about 2 minutes**. Say "I", not "we", for your actions. End with a lesson, which shows you reflect.

**Example: "Tell me about a time you found a bug in production."**

> **S:** In my lakehouse project, the revenue dashboard showed about 8% more revenue for some customers than the source orders.
> **T:** I owned the pipeline, so I needed to find the cause and make sure it couldn't happen again.
> **A:** I reconciled counts layer by layer and saw gold had more rows than silver, which pointed to a fan-out. A grain check found duplicate order IDs in the fact table. The cause was a join to the SCD2 customer dimension without the point-in-time condition, so customers with two versions matched twice. I fixed the join, added a grain test to the quality gate that fails the job on duplicate keys, and wrote a short note explaining which days had been affected.
> **R:** Revenue reconciled exactly for every day, and the new test would have caught the bug on its first run. I learned to add a grain check whenever I join to a history table.

## Your story bank

Prepare **6–8 stories** that can be adapted to many questions. Map them from your work in this plan:

| Theme | Common questions | Where your story comes from |
|---|---|---|
| **Debugging / problem solving** | "Hardest bug?", "A time something broke?" | DATA-102 fan-out bug; DATA-107 incident; Project 1 data quality surprises |
| **Ownership** | "Something you drove end to end?" | The flagship: from generator to CI/CD |
| **Learning fast** | "Learn a new technology quickly?" | Learning Databricks itself; bundles or AUTO CDC from docs |
| **Stakeholders / communication** | "Explain something technical to non-technical people?", "Disagreed with a stakeholder?" | DATA-103 late data explanation; metric definitions; DATA-105 erasure note to Legal |
| **Quality / high standards** | "A time you improved quality?" | Expectations + quarantine; quality gate; tests |
| **Mistake / failure** | "A mistake you made?" | Something real: a lost checkpoint, a leaky ML feature, a wrong estimate |
| **Prioritization / trade-offs** | "Too much to do?", "A trade-off you made?" | Choosing MV vs. streaming table; scope cuts in the capstone |
| **Teamwork / feedback** | "Received difficult feedback?" | Code review on your PRs, a mentor's comments, or a previous job |

For career changers: **stories from previous jobs count**, especially for stakeholder, teamwork and conflict questions. A teacher who handled 30 difficult parents or a support agent who calmed angry customers has strong stakeholder stories. Connect them to data work in the result: "…which is how I approach explaining data issues to stakeholders now".

## Questions you should expect

1. Tell me about yourself. (Use your 60-second pitch.)
2. Why data engineering / analytics / ML? Why this company?
3. Tell me about a project you're proud of.
4. Tell me about a time you made a mistake.
5. Describe a time you disagreed with someone. How did you resolve it?
6. Tell me about a time you had to learn something quickly.
7. How do you prioritize when everything is urgent?
8. Tell me about a time you explained something technical to a non-technical person.
9. Describe a time you improved a process.
10. What do you do when you're stuck?

## Answering "a mistake you made"

Pick a **real** mistake with consequences you fixed: not a humble-brag ("I work too hard"), and not a disaster that shows poor judgment. Structure:
1. What happened, owning it plainly.
2. How you noticed.
3. How you fixed the immediate problem.
4. What you changed so it doesn't happen again.

> Example skeleton: "I deleted a streaming checkpoint to 'reset' a stream in my project, and it re-ingested every file, duplicating a week of orders. I noticed because my quality gate's grain check failed. I rebuilt the affected tables from bronze, then documented the rule: checkpoints are never deleted without also rebuilding the target. Now I use a new checkpoint plus `CREATE OR REPLACE`, deliberately."

## Your questions for them

Always have 3–4 questions. They signal seniority and help you choose:
- "What does the data platform look like today, and what's the biggest pain point?"
- "How do changes get to production? How is code reviewed?"
- "What would success look like for this role in 6 months?"
- "How does the team handle on-call and incidents?"
- "Who would I learn from day to day?"

> **On the job:** The habits interviewers probe for are the ones that make you good at the job: owning outcomes, communicating early, learning from mistakes, caring about quality. Practising these stories is also practising how you'll talk about your work in stand-ups, reviews and promotion conversations.

```quiz
Q: In a STAR answer, which part should take the most time?
- [ ] Situation
- [ ] Task
- [x] Action: what you did and why
- [ ] Result
> Interviewers are assessing your actions and reasoning.

Q: Which is the best "mistake" story?
- [ ] "I'm a perfectionist and work too hard"
- [x] A real mistake you owned, fixed, and prevented from recurring
- [ ] A mistake caused by a teammate
> Ownership plus prevention is what they're looking for.
```

## Checklist
- [ ] Write your 60-second "tell me about yourself"
- [ ] Write 6–8 STAR stories mapped to the themes table
- [ ] Prepare a real "mistake" story with prevention
- [ ] Practise 5 of the 10 questions out loud (record yourself), keeping each under 2 minutes
- [ ] Write 4 questions to ask interviewers
