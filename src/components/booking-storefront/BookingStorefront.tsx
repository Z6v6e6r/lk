import { IS_DEV_RELEASE_CHANNEL, TOURNAMENT_SIGNUP_BUNDLE_URL } from "../../consts/api_config";
import { resolveOverlayBundleUrl } from "../../utils/overlayBundleUrl";
import { RemoteWidgetHost } from "../UI/RemoteWidgetHost";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import FindGamePage from "../games/FindGamePage";
import GamesPage from "../games/GamesPage";
import { bookingScreens, bookingStorefrontPath, type BookingRoute, type BookingScreen } from "./bookingStorefrontRoute";
import lk2Skin from "../../lk-pilot/lk2-skin.css?inline";
import "./BookingStorefront.css";

// The preview owns its document. In Tilda the same skin belongs only to the mounted booking widget.
const bookingSkin = lk2Skin.replace(/html\[data-preview-skin(?:=['"]?lk2['"]?)?\](?: (?:body|#root))?/g, ".lk-booking-storefront");

const GROUP_SCHEDULE_BUNDLE_URL = resolveOverlayBundleUrl(undefined, "group-schedule", IS_DEV_RELEASE_CHANNEL);
const detailLists = {
  "game-join": "game-list",
  "training-join": "training-booking",
  "tournament-join": "tournament-booking",
} as const;

function href(screen: BookingScreen, id?: string | null, date?: string | null) {
  return appendCurrentAuthModeToNavigableUrl(bookingStorefrontPath(screen, id, date)).href;
}

function open(screen: BookingScreen, id?: string, date?: string | null) {
  window.location.assign(href(screen, id, date));
}

const backToMatrix = () => open("matrix");

function BookingScreenContent({ screen, eventId, date }: BookingRoute) {
  const list = detailLists[screen as keyof typeof detailLists];
  if (list && !eventId) {
    return <section className="lk-booking-information"><h1>{bookingScreens[screen]}</h1>
      <p>Выберите событие, чтобы открыть его карточку.</p><a href={href(list)}>{bookingScreens[list]}</a>
    </section>;
  }
  switch (screen) {
    case "game-booking":
      return <GamesPage publicCreateEntry onBack={() => open("game-list")} />;
    case "game-join":
      return <GamesPage openGameId={eventId} onBack={() => open("game-list")} />;
    case "game-list":
      return <FindGamePage bookingStorefront includeGamePlusTrainer cabinetUrl={href("game-list")} onBack={() => open("matrix")} />;
    case "training-booking":
    case "training-join":
      return <RemoteWidgetHost src={GROUP_SCHEDULE_BUNDLE_URL} globalName="LKWidgetGroupSchedule"
        onClose={backToMatrix} loadingText="Загружаем тренировки…"
        data={{ exerciseId: eventId, date, onOpenTraining: (id: string, selectedDate: string | null) => open("training-join", id, selectedDate) }} />;
    case "tournament-booking":
    case "tournament-join":
      return <RemoteWidgetHost src={TOURNAMENT_SIGNUP_BUNDLE_URL} globalName="LKWidgetTournamentSignup"
        onClose={backToMatrix} loadingText="Загружаем турниры…"
        data={{ tournamentId: eventId, date, onOpenTournament: (id: string, selectedDate: string | null) => open("tournament-join", id, selectedDate) }} />;
    case "matrix":
      return <section className="lk-booking-information">
        <h1>Способы записи</h1>
        <p>Выберите игру, тренировку или турнир. Цена разового участия и доступные абонементы появятся при записи на выбранное событие.</p>
        <div className="lk-booking-methods">
          {(["game-list", "training-booking", "tournament-booking"] as const).map(item => (
            <a key={item} href={href(item)}>{bookingScreens[item]}</a>
          ))}
        </div>
        <a href={appendCurrentAuthModeToNavigableUrl("/sub_hab").href}>Резидентство и абонементы</a>
      </section>;
  }
}

export default function BookingStorefront({ route }: { route: BookingRoute }) {
  const activeList = detailLists[route.screen as keyof typeof detailLists];
  return <div className="lk-booking-storefront">
    <style>{bookingSkin}</style>
    <header className="lk-booking-header">
      <a href={appendCurrentAuthModeToNavigableUrl("/lk_new").href}>Личный кабинет</a>
      <nav aria-label="Экраны записи">
        {(Object.keys(bookingScreens) as BookingScreen[]).filter(screen => !(screen in detailLists) || screen === route.screen).map(screen => (
          <a key={screen} href={href(screen, screen === route.screen ? route.eventId : null, screen === route.screen ? route.date : null)}
            aria-current={screen === route.screen ? "page" : undefined} data-section={screen === activeList ? "current" : undefined}>{bookingScreens[screen]}</a>
        ))}
      </nav>
    </header>
    <BookingScreenContent key={`${route.screen}:${route.eventId ?? ""}:${route.date ?? ""}`} {...route} />
  </div>;
}
