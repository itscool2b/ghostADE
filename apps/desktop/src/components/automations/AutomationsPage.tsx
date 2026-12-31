import { UserRound } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { GeneralPreferences, RemoteStatus, Schedule, ScheduleList } from "../../bindings";
import { type AccountApi, type AccountStanding, accountApi } from "../../lib/account";
import type { AppStore } from "../../lib/chat/appStore";
import type { Transport } from "../../lib/chat/transport";
import { errorMessage } from "../../lib/errors";
import { useClock, usePageVisible } from "../../lib/hooks";
import { linkTone, type RemoteApi, remoteApi } from "../../lib/remote";
import type { RoleCatalog } from "../../lib/roles";
import {
  placesOf,
  type SchedulesStore,
  schedulesStore,
  standsWords,
  switchedOff,
} from "../../lib/schedules";
import { DEFAULT_GENERAL, generalApi, type SetupApi, setupApi } from "../../lib/setup";
import type { WorkspaceStore } from "../../lib/workspace";
import { ProjectDialog } from "../chat/ProjectDialog";
import { type OverlayHandle, OverlayPanel } from "../OverlayPanel";
import { Fold, Notice, Section, State, Switch } from "../settings/SettingsRow";
import { useWhole } from "../whole";
import { AddressCard } from "./AddressCard";
import { EditSchedule } from "./EditSchedule";
import { type AddressMaker, NewAutomation } from "./NewAutomation";
import type { ScheduleWorld } from "./ScheduleForm";
import { Schedules } from "./Schedules";
import "../settings/settings.css";
import "./automations.css";

/** What new chats start with: what the window last read, and read once more. */
function useGeneral(setup: SetupApi): GeneralPreferences {
  const [general, setGeneral] = useState(() => setup.last?.()?.preferences.general);
  useEffect(() => {
    let live = true;
    setup.snapshot().then(
      (snapshot) => {
        if (live) setGeneral(snapshot.preferences.general);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [setup]);
  return general ?? DEFAULT_GENERAL;
}

/** Remote access and the account it hangs on, for the automations a service starts. */
function useRemote(api: RemoteApi, account: AccountApi) {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [standing, setStanding] = useState<AccountStanding | null>(
    () => account.standing?.() ?? null,
  );
  useEffect(() => {
    let live = true;
    api.status().then(
      (value) => {
        if (live) setStatus(value);
      },
      (failure) => {
        if (live) setError(errorMessage(failure));
      },
    );
    const stop = api.subscribe((value) => {
      if (live) setStatus(value);
    });
    const leave = account.subscribe((value) => {
      if (live) setStanding(value);
    });
    return () => {
      live = false;
      stop();
      leave();
    };
  }, [api, account]);
  // The site is asked how the account stands. Nobody it does not concern is asked about: only who
  // uses remote access, or is about to.
  const ask = useCallback(() => {
    account.status().then(setStanding, () => {});
  }, [account]);
  const used = status !== null && (status.enabled || status.automations.length > 0);
  useEffect(() => {
    if (used) ask();
  }, [used, ask]);
  const run = useCallback(async (action: () => Promise<RemoteStatus>) => {
    setError(null);
    try {
      setStatus(await action());
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);
  return {
    status,
    error,
    ask,
    run,
    show: setStatus,
    signedOut: standing?.available === true && !standing.signed_in,
  };
}

/** What a service's automations are, and what stands in their way now. */
function sentNote(status: RemoteStatus | null): string {
  const what = "A service calls an address, and an agent starts on what it sent.";
  if (status === null) return what;
  if (!status.enabled) return `${what} This needs remote access, which is off.`;
  switch (status.link.state) {
    case "online":
      return what;
    case "offline":
      return `${what} Not reachable right now; trying again. ${status.link.reason}`;
    default:
      return `${what} Connecting to Ghost's relay…`;
  }
}

/**
 * Automations (docs/automations.md): everything that starts by itself, over the window as the
 * Dashboard is. First what starts at a time, a row a schedule; then what starts when a service
 * sends something to an address, the ones Settings > Remote access shows, with the switch of the
 * remote access they need. One button makes either. The core decides when a schedule is due, what
 * it may do and when it stops by itself; the page shows it and says what the person wants.
 */
export function AutomationsPage({
  app,
  transport,
  workspace,
  store = schedulesStore,
  remote = remoteApi,
  account = accountApi,
  catalog = generalApi,
  setup = setupApi,
  os,
  projectId = null,
  making = false,
  onOpenChat,
  onRemote,
  onAgents,
  onClose,
}: {
  readonly app: AppStore;
  readonly transport: Transport;
  readonly workspace: WorkspaceStore;
  readonly store?: SchedulesStore;
  readonly remote?: RemoteApi;
  readonly account?: AccountApi;
  readonly catalog?: RoleCatalog;
  readonly setup?: SetupApi;
  /** The system Ghost runs on, for what it calls the tray. */
  readonly os: string;
  /** The project that is open in the window: a new schedule works there. */
  readonly projectId?: string | null;
  /** It opens with the dialog that makes one. */
  readonly making?: boolean;
  readonly onOpenChat: (id: string) => void;
  readonly onRemote: () => void;
  readonly onAgents: () => void;
  readonly onClose: () => void;
}) {
  const { list, error } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const { agents } = useSyncExternalStore(app.subscribe, app.getSnapshot, app.getSnapshot);
  const { data } = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
    workspace.getSnapshot,
  );
  const general = useGeneral(setup);
  const access = useRemote(remote, account);
  const now = useClock(true, 10_000);
  const panel = useRef<OverlayHandle>(null);
  /** The dialog that is open: one that makes one, a copy of one, or a change to one. */
  const [open, setOpen] = useState<
    | { readonly type: "new" }
    | { readonly type: "copy"; readonly of: Schedule }
    | { readonly type: "edit"; readonly id: string }
    | null
  >(making ? { type: "new" } : null);
  const [addingProject, setAddingProject] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);

  // Which ones Ghost switched off is news until somebody looks at this page.
  const looking = usePageVisible();
  const news = switchedOff(list).length > 0;
  useEffect(() => {
    if (looking && news) store.change(() => store.api.seen()).catch(() => {});
  }, [looking, news, store]);

  const projects = data?.projects ?? [];
  const leaveFor = (then: () => void) => {
    if (panel.current) panel.current.close(then);
    else then();
  };
  const world: ScheduleWorld | null = list && {
    store,
    list,
    places: placesOf(projects),
    projectId,
    agents,
    general,
    catalog,
    onProject: () => setAddingProject(true),
    onAgents: () => leaveFor(onAgents),
  };
  const { status } = access;
  const listed = projects.filter((project) => !project.loose).map(({ id, name }) => ({ id, name }));
  const address: AddressMaker = {
    projects: listed,
    create: async (name, project, instruction) => {
      if (!status?.enabled) access.show(await remote.setEnabled(true));
      return remote.createAutomation(name, project, instruction);
    },
    off: status?.enabled === false,
    refusal: access.signedOut
      ? "This needs remote access, and that a Ghost account. Sign in under Settings, Remote access."
      : listed.length === 0
        ? "Its tasks start in a project, and there is none yet."
        : null,
  };
  const edited =
    open?.type === "edit" ? (list?.schedules.find(({ id }) => id === open.id) ?? null) : null;
  const close = () => setOpen(null);
  return (
    <OverlayPanel
      title="Automations"
      summary={standsWords(list, now)}
      summaryTestId="automations-summary"
      closeLabel="Close automations"
      size="page"
      className="automations"
      testId="automations"
      handle={panel}
      onClose={onClose}
      actions={
        <button
          type="button"
          className="g-button g-button-primary g-button-28"
          data-testid="automation-new"
          disabled={world === null}
          onClick={() => setOpen({ type: "new" })}
        >
          New automation
        </button>
      }
    >
      <Whole
        ready={(list !== null || error !== null) && (status !== null || access.error !== null)}
      >
        <Section
          title="On a schedule"
          note={`They start while this computer is on and Ghost is open, in the ${os === "macos" ? "menu bar" : "tray"} too.`}
        >
          {error ? (
            <Notice tone="danger" role="alert">
              Ghost could not read the schedules and tries again. {error}
            </Notice>
          ) : null}
          {world ? (
            <Schedules
              world={world}
              now={now}
              fresh={fresh}
              onOpenChat={(id) => leaveFor(() => onOpenChat(id))}
              onEdit={(id) => setOpen({ type: "edit", id })}
              onDuplicate={(of) => setOpen({ type: "copy", of })}
            />
          ) : error ? null : (
            <p className="g-section-note g-slow" role="status">
              Reading the schedules…
            </p>
          )}
          {list ? <HowTheyRun list={list} /> : null}
        </Section>
        <Section
          title="When something is sent"
          note={sentNote(status)}
          action={
            <span className="g-card-aside">
              {status ? (
                <State tone={linkTone(status)} className="automations-remote">
                  Remote access
                </State>
              ) : null}
              <Switch
                label="Remote access"
                testId="automations-remote-enabled"
                checked={status?.enabled ?? false}
                disabled={status === null}
                onChange={(on) => void access.run(() => remote.setEnabled(on))}
              />
            </span>
          }
        >
          {access.error ? (
            <Notice tone="danger" role="alert">
              {access.error}
            </Notice>
          ) : null}
          {access.signedOut ? (
            <Notice
              testId="automations-signed-out"
              icon={<UserRound size={16} aria-hidden="true" />}
              action={
                <button
                  type="button"
                  className="g-button g-button-outline g-button-28"
                  onClick={() => leaveFor(onRemote)}
                >
                  Open remote access
                </button>
              }
            >
              Remote access needs a Ghost account, and nobody is signed in.
            </Notice>
          ) : null}
          {status && (!access.signedOut || status.automations.length > 0) ? (
            <Addresses
              status={status}
              projectName={(id) =>
                projects.find((project) => project.id === id)?.name ?? "a project that is gone"
              }
              now={now}
              api={remote}
              run={access.run}
            />
          ) : null}
        </Section>
      </Whole>
      {world && (open?.type === "new" || open?.type === "copy") ? (
        <NewAutomation
          world={world}
          copyOf={open.type === "copy" ? open.of : null}
          address={address}
          onSent={access.ask}
          onMade={setFresh}
          onClose={() => {
            close();
            // What one with an address left behind: a row, and remote access on.
            void access.run(() => remote.status());
          }}
        />
      ) : null}
      {world && edited ? <EditSchedule world={world} schedule={edited} onClose={close} /> : null}
      {addingProject ? (
        <ProjectDialog
          store={workspace}
          transport={transport}
          agents={agents}
          onClose={() => setAddingProject(false)}
        />
      ) : null}
    </OverlayPanel>
  );
}

/** The page's parts, drawn together once their first answers are there. */
function Whole({ ready, children }: { readonly ready: boolean; readonly children: ReactNode }) {
  useWhole(ready);
  return children;
}

/** What holds for every schedule, folded: the core keeps to all of it. */
function HowTheyRun({ list }: { readonly list: ScheduleList }) {
  return (
    <Fold summary="How schedules run">
      <p>
        Each run is an ordinary chat with the access you chose. When its agent asks something it
        waits for you, and when it is done you are told, as with any chat.
      </p>
      <p>
        One that was due while this computer slept or Ghost was closed runs once when it is back, if
        that is less than a day late. Keep awake, in Settings under General, holds the computer
        awake while agents work, not between two runs.
      </p>
      <p>
        While a run still works, the next one of that schedule is left out. At most {list.at_once}{" "}
        schedules work at the same time, and one starts at most {list.runs_a_day} times in 24 hours.
        After three failed runs in a row Ghost switches it off and says so.
      </p>
    </Fold>
  );
}

/** The automations a service starts, with which of their rows are open. */
function Addresses({
  status,
  projectName,
  now,
  api,
  run,
}: {
  readonly status: RemoteStatus;
  readonly projectName: (id: string) => string;
  readonly now: number;
  readonly api: RemoteApi;
  readonly run: (action: () => Promise<RemoteStatus>) => Promise<void>;
}) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const { plan } = status;
  return (
    <AddressCard
      automations={status.automations}
      projectName={projectName}
      paused={(id) => plan?.settled === true && plan.paused.includes(id)}
      now={now}
      opened={opened}
      onToggle={(id) =>
        setOpened((current) => {
          const next = new Set(current);
          if (!next.delete(id)) next.add(id);
          return next;
        })
      }
      none="No address yet"
      api={api}
      run={run}
    />
  );
}
