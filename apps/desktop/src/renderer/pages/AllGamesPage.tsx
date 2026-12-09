import type { GameRecord } from '../../shared/api.js';
import { GamesBrowser } from '../components/GamesBrowser.js';

export function AllGamesPage(props: {
  games: GameRecord[];
  onRefresh: () => void;
  onOpenDetail: (game: GameRecord, tab?: 'overview' | 'saves') => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  return (
    <GamesBrowser
      games={props.games}
      title="All Games"
      subtitle="Every installed game, including hidden and private entries."
      includeHiddenFilter
      onRefresh={props.onRefresh}
      onOpenDetail={props.onOpenDetail}
      notify={props.notify}
    />
  );
}
