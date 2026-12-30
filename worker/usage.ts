/** Durable Object가 받는 것 중 여기서 쓰는 부분 */
interface State {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    setAlarm(time: number): Promise<void>;
    deleteAll(): Promise<void>;
  };
}
interface Today { day: number; total: number; people: Record<string, number> }
export interface Limits { person: number; total: number }

const DAY = 86_400_000;
const KST = 9 * 3_600_000;

/**
 * Claude로 로그인한 사람들이 오늘(한국 시각) Claude를 부른 횟수. 요금을 주인이 내므로 한 사람분과 전체를 모두 막는다.
 * 하나의 객체가 순서대로 처리하므로 동시에 여러 번 불러도 한도를 넘지 않는다.
 */
export class Usage {
  private storage: State['storage'];
  constructor(state: State) {
    this.storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const { user, limits } = (await request.json()) as { user: string; limits: Limits };
    return Response.json({ allowed: await this.take(user, limits) });
  }

  async take(user: string, limits: Limits, now = Date.now()): Promise<boolean> {
    const day = Math.floor((now + KST) / DAY);
    let today = await this.storage.get<Today>('today');
    if (today?.day !== day) {
      today = { day, total: 0, people: {} };
      await this.storage.setAlarm((day + 1) * DAY - KST);
    }
    const used = today.people[user] ?? 0;
    if (used >= limits.person || today.total >= limits.total) return false;
    today.people[user] = used + 1;
    today.total += 1;
    await this.storage.put('today', today);
    return true;
  }

  /** 날이 바뀌면 누가 몇 번 썼는지 지운다. */
  async alarm(): Promise<void> {
    await this.storage.deleteAll();
  }
}
