// The design write-up (milestone 3, T6): the decision records told as one story, in the order a
// reader needs it. Every claim cites its record with <Record>, and test/demo/records.test.ts
// checks that every section cites one and every record is cited somewhere.
import { SiteBar } from '../site/SiteBar.tsx';
import { LOG_TRIAGE_URL, NPM_URL, REPO_URL } from '../site/links.ts';
import { Comparison } from './Comparison.tsx';
import { ApprovalDiagram, RecoveryDiagram, RunTreeDiagram } from './diagrams.tsx';
import { Record, TroupeRecord } from './Record.tsx';

const TROUPE_URL = 'https://troupe.kylewillett.com/';

const SECTIONS = [
  ['journal', 'A run is an actor, and its journal is the run'],
  ['children', 'Side effects happen in supervised children'],
  ['recovery', 'Recovery, and the one thing that can’t be known'],
  ['verbatim', 'The model’s words, kept verbatim'],
  ['trees', 'Agent trees'],
  ['people', 'People: an approval is a wait in the journal'],
  ['watching', 'Watching a run'],
  ['evals', 'Evals on replay'],
  ['cluster', 'Many runs across nodes'],
  ['providers', 'Two providers and no dependencies'],
  ['browser', 'Why the demo runs in your browser'],
  ['others', 'Where Steadfast sits among the others'],
  ['next', 'What’s next'],
] as const;

export function WriteUp() {
  return (
    <div className="writeup">
      <SiteBar page="how-it-works" />
      <main className="wu-main">
        <article className="wu-article">
          <header className="wu-head">
            <p className="wu-eyebrow">Design write-up</p>
            <h1>How Steadfast works</h1>
            <p className="wu-lede">
              The design behind{' '}
              <a href={NPM_URL}>
                <code>@kylewillett/steadfast</code>
              </a>
              , a runtime for durable AI agents in TypeScript. Each choice links to its decision
              record, which has the alternatives and the evidence in full.
            </p>
          </header>

          <section className="wu-summary" aria-labelledby="summary">
            <h2 id="summary">In short</h2>
            <p>
              An AI agent is a program that works on a task by asking a language model what to do
              next, doing it, and asking again. A single task can take minutes and dozens of steps,
              and any of them can fail: the model is busy, a service is down, or the computer
              running it restarts.
            </p>
            <p>
              Steadfast keeps a diary for every agent. Everything the agent learns, each answer from
              the model and each result of an action, is written down before the agent acts on it.
              If the program stops halfway, it reads the diary back and carries on from the step it
              was on, without asking the model again for anything it already knew.
            </p>
            <p>
              Each step runs on its own, watched over by the agent, so a step that fails is tried
              again after a pause while the rest carries on. An agent can hand part of its work to
              another agent, which keeps its own diary. And when it needs a person’s say-so, the
              question goes in the diary too, so it’s still waiting for an answer after a restart.
            </p>
            <p>
              Since the diary holds everything, a run that happened once can be played back as a
              test, with no model: against a changed agent, to see where it would go differently, or
              thousands of times over with things breaking on purpose, to check it never does what
              it mustn’t, such as paging someone twice.
            </p>
            <p>
              And since any computer can read the diary, thousands of agents can share several
              computers. When one computer dies, its agents carry on from their diaries on the
              others, a few seconds later.
            </p>
            <p className="wu-cta">
              <a href="../">Watch it in the demo</a>, where an agent triages an outage in your
              browser and you can break it, <a href="../evals/">see it tested</a> seed after seed,{' '}
              <a href="../cluster/">kill one of three computers</a> running 300 of them, or install
              it with <code>npm install @kylewillett/steadfast</code>.
            </p>
          </section>

          <nav className="wu-toc" aria-label="Contents">
            <ol>
              {SECTIONS.map(([id, title]) => (
                <li key={id}>
                  <a href={`#${id}`}>{title}</a>
                </li>
              ))}
            </ol>
          </nav>

          <section id="journal" aria-labelledby="journal-h">
            <h2 id="journal-h">A run is an actor, and its journal is the run</h2>
            <p>
              Steadfast is built on <a href={TROUPE_URL}>Troupe</a>, an actor framework. An agent’s
              run is one persistent actor, with its own event stream: the journal{' '}
              <Record id="0001" />. Every fact the run learns from outside, each model response and
              each tool result, is persisted as an event before the run acts on it, and the run’s
              state is a pure fold of those events.
            </p>
            <p>
              The journal holds facts, never intentions. There’s no “started the tool call” event to
              reconcile after a crash: what to do next is worked out from the state, every time, so
              a run that’s recovered decides exactly as the run that was running would have.
            </p>
            <p>
              Troupe hands every actor its clock and its random numbers <TroupeRecord id="0003" />,
              and Steadfast never reads either for itself. That’s what lets a whole run go by in a
              test, on virtual time, in milliseconds.
            </p>
          </section>

          <section id="children" aria-labelledby="children-h">
            <h2 id="children-h">Side effects happen in supervised children</h2>
            <p>
              The run never calls a model or a tool itself. For each piece of work it spawns a child
              actor that makes one call and stops <Record id="0002" />. The run supervises each
              child with Troupe’s restart-with-backoff strategy <TroupeRecord id="0006" />, so a
              model call that’s rate-limited, or a tool whose service is down, restarts alone, after
              a delay, while the run and its other steps carry on.
            </p>
            <p>
              A child that hits a retryable failure tells the run first, so the attempt is
              journaled, and then throws. A model’s <code>retry-after</code> raises that restart’s
              delay <TroupeRecord id="0041" />. The run counts attempts from its journal, so the
              count survives a crash, and each restart is a fresh incarnation of the child{' '}
              <TroupeRecord id="0008" />, with nothing left over from the one that failed.
            </p>
            <RunTreeDiagram />
          </section>

          <section id="recovery" aria-labelledby="recovery-h">
            <h2 id="recovery-h">Recovery, and the one thing that can’t be known</h2>
            <p>
              When a process dies, a new one spawns the run again, and Troupe replays its journal
              into state <Record id="0001" />. Model calls have no side effects, so an unfinished
              one is simply made again.
            </p>
            <RecoveryDiagram />
            <p>
              Tools are different, because a tool that was cut off may or may not have had its
              effect, and nothing in the journal can say which. So a tool declares whether it’s{' '}
              <code>idempotent</code> <Record id="0003" />. An idempotent tool runs again, with an
              idempotency key that’s the same on every attempt: <code>runId:step:callId</code>. A
              tool that isn’t idempotent never runs twice. The run records it as interrupted, says
              it may or may not have run, and the model decides what to do, as it would with any
              other result.
            </p>
            <p>
              That’s at least once for idempotent tools and at most once for the rest, and the
              people who write tools make one choice to get the right one.
            </p>
          </section>

          <section id="verbatim" aria-labelledby="verbatim-h">
            <h2 id="verbatim-h">The model’s words, kept verbatim</h2>
            <p>
              Each response keeps the provider’s content exactly as it came, beside Steadfast’s
              reading of it: its text, its tool calls, why it stopped, and what it used{' '}
              <Record id="0005" />. So a run can be read back, or replayed, with no model at all,
              and the provider gets its own blocks back on the next turn, thinking signatures
              included.
            </p>
            <p>
              Providers have rules for what may be sent back, though. When Anthropic’s API hands a
              response to a fallback model partway through, for example, some of what the declined
              model wrote before the hand-over must be left out when the turn goes back. The journal
              stays verbatim, and each adapter applies only its provider’s documented rules, as it
              builds the request <Record id="0010" />. What’s sent is derived, never journaled, so a
              journal written before a rule changes still works after it.
            </p>
            <p>
              Verbatim also means a long run can’t make room by trimming its old turns: on current
              Claude models, an edit to earlier turns invalidates the thinking after it. So a run
              that grows too big compacts instead. It asks the model for a summary of the work so
              far, in a supervised step like any call, journals it, and carries on from the input
              and the summary alone, with nothing from before sent again <Record id="0031" />. On a
              real model the summaries kept every line that mattered, but each one is a call sent
              the whole transcript, so it pays only when many steps follow it. A run compacts only
              when its agent says at what size <Record id="0033" />.
            </p>
            <p>
              The providers can manage context too, on their side. Anthropic’s API can compact a
              conversation or clear old tool results from what the model reads, and OpenAI’s can
              compact one. Each adapter takes it as an option. The request is still the whole
              transcript, and what comes back, such as a compaction block, is journaled and sent
              back as it came, so the run, its journal and replay don’t change <Record id="0032" />.
            </p>
          </section>

          <section id="trees" aria-labelledby="trees-h">
            <h2 id="trees-h">Agent trees</h2>
            <p>
              An agent can hand a task to another agent, as a tool call. The sub-agent’s run is a
              persistent child of the parent’s, with a journal of its own, and an id derived from
              the parent’s journal, so a recovering parent finds the same sub-run{' '}
              <Record id="0006" />. An interrupted sub-run isn’t retried or reported as “may have
              run”. It resumes, from its own journal, at the step it was on.
            </p>
            <p>
              Limits are handed down too: a sub-run gets its parent’s deadline, what’s left of its
              token budget, and one less level of depth.
            </p>
            <p>
              Cancelling is journaled in every run of the tree <Record id="0008" />. A run that
              finishes, for any reason, tells each live sub-run to cancel, and reports only once
              every run under it has written its own end. A run that finished before its sub-runs
              had closed closes them whenever it’s spawned again, so a crash at the wrong moment
              never leaves an orphan running.
            </p>
          </section>

          <section id="people" aria-labelledby="people-h">
            <h2 id="people-h">People: an approval is a wait in the journal</h2>
            <p>
              A tool can need a person’s approval, always or depending on its input. Whether it does
              is decided once, when the model asks for it, and journaled in the same write as the
              model’s response <Record id="0007" />. From then on the wait is derived from state,
              never from the tool’s definition, so a run recovered on newer code waits as it did.
            </p>
            <ApprovalDiagram />
            <p>
              A decision is a message to the run, and an event in its journal. The first one wins. A
              timeout is a timer, measured from when the request was journaled, and re-armed on
              recovery for what’s left of it. Every approval event carries a tag, so an app can list
              every pending approval across every run with one Troupe projection, without polling.
            </p>
          </section>

          <section id="watching" aria-labelledby="watching-h">
            <h2 id="watching-h">Watching a run</h2>
            <p>
              A run tells a ref of its caller’s choosing about its progress: each event once it’s
              journaled, with its position in the journal, and the model’s text as it’s written, as
              a preview that’s never journaled <Record id="0009" />. On every spawn it first says
              how far recovery got, so a listener reads the journal up to there and hears the rest,
              and gets every event exactly once.
            </p>
            <p>
              The run view on this site is built from that and the journal alone, with nothing
              private from Steadfast or Troupe <Record id="0012" />. It fills any gap in what it
              heard from the journal, and scrubbing a run’s timeline folds its events again up to
              the one picked. Like Troupe’s Backstage inspector, it only watches{' '}
              <TroupeRecord id="0021" />. And it sits beside Backstage, embedded on the same page{' '}
              <TroupeRecord id="0045" />, rather than copying it: the run view shows what each agent
              did, and Backstage shows the actors doing it, with each restart and its backoff.
            </p>
          </section>

          <section id="evals" aria-labelledby="evals-h">
            <h2 id="evals-h">Evals on replay</h2>
            <p>
              A run that happened once can be a test that runs forever, for free. A recording is a
              copy of a run tree’s journals and of the agents that wrote them, as one JSON value,
              and each run’s first event holds a hash of everything its model was told, so a
              recording knows it holds the agent its run ran with <Record id="0015" />. The run view
              opens a recording as it opens a live run, with nothing running at all.
            </p>
            <p>
              Replayed against a changed agent, with no model, a recording answers each step for as
              long as the request matches the one recorded. The tools really run, so a changed tool
              shows up where its result first reaches the model. Where the request no longer
              matches, the replay stops and says where and why: a tool returned something else, an
              input the new schema rejects, a call that now needs approval, a budget the run would
              break <Record id="0016" />. It never guesses what the model would have said to
              something it wasn’t asked. A changed prompt stops every replay at step 1, and only a
              live run, which a person starts, says what happens next.
            </p>
            <p>
              Rehearsed on Troupe’s simulated node, the same recording runs seed after seed under
              faults drawn from each seed: kills, a slow or failing journal and drifting clocks, and
              Steadfast’s own rate limits, hung model calls, cut-off answers and crashed tools,
              declared to Rehearsal so they’re drawn, shrunk and replayed with its own{' '}
              <TroupeRecord id="0049" /> <Record id="0017" />. Each seed is checked for what must
              hold for an agent run, such as a page that’s never sent twice, by invariants that read
              only what the run left behind. To prove they catch what they’re for, bugs are planted
              in the run, each found by what it breaks, as Troupe’s are <TroupeRecord id="0040" />.
              A failure is shrunk to the fewest faults that still break it, and one printed line
              replays it exactly.
            </p>
            <p>
              A run that compacts is replayed and rehearsed the same way. Its summary is a model
              call of its own, answered from the summary it journaled, and faults and kills land on
              it as on any call. An agent that would now compact at another step stops the replay
              there, unless the replay is told to assume it, and an invariant checks that a run only
              ever compacts between steps <Record id="0034" />.
            </p>
            <p>
              An eval runs a set of recorded cases that way and scores each finished run in code,
              with no model judging it, so two results differ only because the agent did. It
              compares two sets of results case by case, with intervals from a seeded random, so a
              change that made things worse is named, and the same comparison gives the same answer
              every time <Record id="0018" />.
            </p>
            <p>
              Steadfast’s first user outside its own examples is{' '}
              <a href={LOG_TRIAGE_URL}>log-triage</a>, an agent that triages logs and is built to be
              measured. It moved onto Steadfast from npm with its prompts, tools and scorer as they
              were. Its 48 test incidents were recorded once on Haiku, for 22 cents, and it scored
              as it had on its own loop, within the spread between identical runs. Now every change
              to it is checked against all 48 recordings with no model call: replayed in 3 seconds,
              and rehearsed under 200 seeds each, 9,600 runs, in under a minute. The move found two
              things Steadfast lacked, text that reached the model as escaped JSON and prompt
              caching, and 0.3.0 added both before anything was recorded.
            </p>
            <p>
              <a href="../evals/">The evals page</a> does all of this in your browser: incident
              4211’s recording, rehearsed in a worker seed after seed, so the page keeps every frame{' '}
              <Record id="0019" />, as Troupe’s rehearsal page does <TroupeRecord id="0044" />.
              Plant a bug, and it’s found, shrunk to one kill, and opened in the run view at the
              moment it broke.
            </p>
          </section>

          <section id="cluster" aria-labelledby="cluster-h">
            <h2 id="cluster-h">Many runs across nodes</h2>
            <p>
              A run is already an actor with a journal <Record id="0001" />, so it can become one of
              Troupe’s sharded entities: each run on one node of a cluster, reachable from any node
              by its id. A shard belongs to whichever node holds its lease in the database{' '}
              <TroupeRecord id="0029" />, and every node works out where a shard should be from the
              members alone <TroupeRecord id="0030" />. Each run is an entity named by its id,
              started by a message, and remembered, so a killed node’s runs come back on the others
              with nobody asking, each with its whole tree of sub-runs, which live and move with
              their root <Record id="0020" />.
            </p>
            <p>
              Messages between nodes arrive at most once <TroupeRecord id="0026" />, so a caller
              asks again until it’s answered, and every message a run takes is safe to repeat:
              starting it, deciding its approvals, cancelling it. A caller on any node follows a run
              by a watch it renews, so the run’s next incarnation, wherever it is, finds the caller
              again, and any event lost on the way is read from the journal <Record id="0021" />.
            </p>
            <p>
              A killed node can’t say it’s gone. Its runs wait out its leases rather than a vote on
              whether it’s down, so two nodes never run the same run at once{' '}
              <TroupeRecord id="0031" />, and a node cut off from most of the cluster stops itself{' '}
              <TroupeRecord id="0042" />. A node that leaves for a deploy, or a shard that moves to
              a new node, is another matter: each run lets its calls in flight finish before it
              moves, so a graceful move repeats no model call and interrupts no tool{' '}
              <Record id="0022" />.
            </p>
            <p>
              All of it is rehearsed on three simulated nodes, 30 runs a seed, under kills, pauses,
              leaves, partitions, slow disks and drifting clocks at once, and each bug planted in it
              is found and replayed from one line <Record id="0023" />. On real processes and
              Postgres, a node killed with <code>kill -9</code> has its runs carrying on elsewhere
              in a median of nine seconds, about a lease, and the kill costs the model calls it had
              in flight, plus about one in a hundred that were answered but not yet written down{' '}
              <Record id="0024" />.
            </p>
            <p>
              <a href="../cluster/">The cluster page</a> shows it in your browser: 300 incident runs
              on three nodes, each run a dot on the node it’s on. Kill a node and its dots go grey,
              then come back on the others a lease later, with a counter of what the kill cost; let
              one leave gracefully and the counter stays at nothing. Open any run, and its timeline
              marks the node each incarnation ran on, read from its journal <Record id="0025" />.
            </p>
          </section>

          <section id="providers" aria-labelledby="providers-h">
            <h2 id="providers-h">Two providers and no dependencies</h2>
            <p>
              Steadfast depends on Troupe and nothing else <Record id="0004" />. Its core runs on
              any JavaScript runtime. A provider’s adapter is an entry point of its own, and takes
              your SDK client, typed by the few methods it calls, so the SDK is an optional peer,
              and your version of it is the one that runs.
            </p>
            <p>
              The second adapter is OpenAI’s Responses API, chosen because it differs from
              Anthropic’s Messages API where Steadfast’s model interface could have been shaped by
              the first <Record id="0011" />. Output items instead of content blocks, arguments as a
              JSON string, encrypted reasoning, and a conversation the server can keep: every
              difference landed in the adapter, and nothing in the model interface or the journal
              changed.
            </p>
          </section>

          <section id="browser" aria-labelledby="browser-h">
            <h2 id="browser-h">Why the demo runs in your browser</h2>
            <p>
              The demo runs the real package, built from the same commit as this page, in your
              browser, on in-memory storage and virtual time <Record id="0013" />, as Troupe’s does{' '}
              <TroupeRecord id="0022" />. Its models are scripted, so there’s no key to leak and no
              server to pay for, and it can be crashed on cue. A kill is a process switch: the old
              system’s writes start failing at once, and a new one starts on the same storage and
              recovers every run.
            </p>
            <p>
              The package is published from CI, never from a laptop, with npm’s trusted publishing
              and provenance <Record id="0014" />, as Troupe’s is <TroupeRecord id="0024" />. Every
              check runs first, including the tests against the lowest Troupe the peer range allows,
              so the range is one somebody tested. Each entry point’s declarations must also match a
              committed report of the API’s shape, so a changed signature is a reviewed commit,
              never an accident <Record id="0026" />. And a journal outlives the version that wrote
              it, so each release’s journals, finished and stopped mid-run, are committed, and every
              later build must fold them and resume the unfinished ones to the end. A journal from a
              newer version is refused, naming both versions, rather than resumed in the wrong place{' '}
              <Record id="0027" />. What 1.0 promises is written down: the names each entry point
              exports, the journal, and the unions a minor version can add to, so code that switches
              over one needs a default. How a run ended is the one union that stays closed, since a
              caller acting on it must know every case. A rehearsal’s seed and its replay line are
              promised within one version, and the line says which <Record id="0028" />.
            </p>
            <p>
              The tests that everything else trusts are tested too. Mutation testing makes small
              changes to the run’s fold and to the invariants, one at a time, and checks that some
              test fails for each. Every change that no test notices gets a new test, or a written
              reason why no input could tell it apart <Record id="0029" />, as Troupe does for its
              own invariants and actor core <TroupeRecord id="0047" />.
            </p>
            <p>
              Most people will try Steadfast through a coding agent, so agents with nothing but the
              npm package try six real tasks, each checked by a test they never see, and what they
              get wrong is fixed where they went wrong <Record id="0030" />. The first round, on
              0.4.0, found that agents got the runtime’s ideas right and how to test them wrong, and
              that one of them had found a tool that isn’t idempotent running twice. The second, on
              the fixes and a guide for agents, passed all 36 runs for a third less. Every agent
              read the guide first, and recipes did better than rules: a crash recipe took round
              one’s five broken crash tests to none.
            </p>
          </section>

          <section id="others" aria-labelledby="others-h">
            <h2 id="others-h">Where Steadfast sits among the others</h2>
            <p>
              Durable agents are a crowded space. Steadfast’s angle is the one this page has told: a
              run is an actor with a journal <Record id="0001" />, its steps are supervised children
              that fail alone <Record id="0002" />, it’s a library with no server or platform to
              adopt <Record id="0004" />, and the model’s responses are journaled verbatim, so a run
              can be read back exactly <Record id="0010" />. Here’s how the others compare, each
              checked against its own docs.
            </p>
            <Comparison />
          </section>

          <section id="next" aria-labelledby="next-h">
            <h2 id="next-h">What’s next</h2>
            <p>
              <strong>1.0.</strong> Five milestones have added an entry point each, the last of them{' '}
              <code>/cluster</code> <Record id="0020" />. Before 1.0, a milestone of its own reviews
              them together, as one API, and hardens what the review finds.
            </p>
            <p>
              <strong>What log-triage asked for.</strong> Its agent ends by calling a tool with its
              verdict, and a Steadfast run can only end when the model stops, so each investigation
              takes one more turn, which is 12% of what it costs. A tool whose result can finish the
              run would save it.
            </p>
            <p>
              The code, the roadmap and every record are <a href={REPO_URL}>on GitHub</a>.
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}
