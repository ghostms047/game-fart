import type { GameRecord } from '../../shared/api.js';
import { GamesBrowser } from '../components/GamesBrowser.js';

export function LibraryPage(props: {
  games: GameRecord[];
  onRefresh: () => void;
  onOpenDetail: (game: GameRecord, tab?: 'overview' | 'saves') => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  return (
    <GamesBrowser
      games={props.games}
      title="My Games"
      subtitle={`${props.games.length} installed game${props.games.length === 1 ? '' : 's'} • all files stay on this PC`}
      includeHiddenFilter={false}
      onRefresh={props.onRefresh}
      onOpenDetail={props.onOpenDetail}
      notify={props.notify}
    />
  );
}
