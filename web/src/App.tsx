import { useRoute } from './lib/router'
import { localRoom } from './lib/device'
import { Home } from './pages/Home'
import { RoomPage } from './pages/Room'
import { RecapPage } from './pages/Recap'
import { TvPage } from './pages/Tv'
import { Button } from './components/ui'
import { navigate } from './lib/router'

export default function App() {
  const route = useRoute()
  switch (route.name) {
    case 'home':
      return <Home />
    case 'room':
      return <RoomPage code={route.code} local={localRoom() === route.code} />
    case 'tv':
      return <TvPage code={route.code} />
    case 'recap':
      return <RecapPage code={route.code} />
    default:
      return (
        <main className="mx-auto flex w-full max-w-md flex-col gap-3 p-6 text-center">
          <h1 className="display text-3xl">Nothing at that address</h1>
          <p className="text-sm text-muted">Room codes are four characters, like K7M9.</p>
          <Button onClick={() => navigate('/')}>Back to the start</Button>
        </main>
      )
  }
}
