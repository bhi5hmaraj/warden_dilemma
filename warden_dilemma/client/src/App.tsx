/**
 * App shell: routing and a light header.
 */

import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import HomePage from './pages/HomePage';
import CreateExperimentPage from './pages/CreateExperimentPage';
import LobbyPage from './pages/LobbyPage';
import GamePage from './pages/GamePage';
import LeaderboardPage from './pages/LeaderboardPage';
import ResultsPage from './pages/ResultsPage';
import { Logo } from './components/ui';

function App() {
  return (
    <BrowserRouter basename="/warden_dilemma">
      <div className="flex min-h-full flex-col">
        <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 pt-3 sm:px-6">
          <Link to="/" className="flex shrink-0 items-end gap-2 whitespace-nowrap text-[20px] leading-none sm:text-[24px]">
            <Logo />
            <span className="pb-1">warden&rsquo;s dilemma</span>
          </Link>
          <nav className="flex items-center gap-3 whitespace-nowrap text-[16px] sm:gap-4 sm:text-[18px]">
            <Link to="/#about" className="hidden text-ink-3 hover:text-ink sm:inline">about</Link>
            <Link to="/leaderboard" className="text-ink-3 hover:text-ink">leaderboard</Link>
            <a href="https://github.com/bhi5hmaraj/warden_dilemma" className="hidden text-ink-3 hover:text-ink sm:inline">source</a>
            <Link to="/create" className="hbtn px-2 py-1 text-[17px] sm:px-3 sm:text-[19px]">new game</Link>
          </nav>
        </header>

        <main className="flex-1">
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/create" element={<CreateExperimentPage />} />
            <Route path="/lobby/:experimentId" element={<LobbyPage />} />
            <Route path="/game/:roomId" element={<GamePage />} />
            <Route path="/results/:experimentId" element={<ResultsPage />} />
            <Route path="/leaderboard" element={<LeaderboardPage />} />
          </Routes>
        </main>

        <footer className="px-4 py-6 text-center text-[15px] text-ink-4">
          people and AI agents, one table, one secret card each round
        </footer>
      </div>
    </BrowserRouter>
  );
}

export default App;
