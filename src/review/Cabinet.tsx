import { useState } from "react";
import { createRoot } from "react-dom/client";
import { UserProfile } from "../components/cabinet/UserProfile";
import { CommunityGameCard } from "../components/cabinet/community-feed/CommunityGameCard";
import { CommunityTournamentCard } from "../components/cabinet/community-feed/CommunityTournamentCard";
import { Modal } from "../components/UI/Modal";
import { CUSTOM_FIELD_IDS } from "../utils/customFields";
import { formatDateMonthLabel, formatWeekdayLabel } from "../components/cabinet/community-feed/feedFormatters";
import "../index.css";
import "../MyApp.css";
import "./review.css";

const profile = {
  id: "review", firstName: "Тестовый", lastName: "игрок", middleName: "",
  email: null, phone: "", sex: "", birthDate: null, photo: null, deposit: 0,
  trialUsed: false, withCard: false, loyaltyCard: "", clientCategory: { id: 0, name: "Демо" },
  customFields: [{ id: CUSTOM_FIELD_IDS.lkPadelLevelNumeric, name: "Уровень", value: ["3.2"] }],
};

const sections = ["Игры", "Тренировки", "Турниры"] as const;
type Section = typeof sections[number];
interface Activity {
  section: Section;
  title: string;
  station: string;
  day: number;
  time: string;
  level: string;
  count: number;
  capacity: number;
  price: number;
  description: string;
}

const schedule: Activity[] = [
  { section: "Игры", title: "Парная игра", station: "Сколково", day: 1, time: "13:00–14:30",
    level: "D+ / C", count: 2, capacity: 4, price: 1312.5,
    description: "Сборная игра на четверых. Стоимость корта делится поровну между игроками." },
  { section: "Игры", title: "Рейтинговая игра", station: "Терехово", day: 2, time: "19:00–20:30",
    level: "C / C+", count: 3, capacity: 4, price: 1800,
    description: "Парный матч с учётом результата в рейтинге. Каждый участник оплачивает своё место." },
  { section: "Тренировки", title: "Игра у сетки", station: "Сколково", day: 1, time: "18:00–19:30",
    level: "D+ / C", count: 2, capacity: 4, price: 3200,
    description: "Групповая тренировка. Разберём выход к сетке, выбор позиции и удар с лёта." },
  { section: "Тренировки", title: "Индивидуальная тренировка", station: "Терехово", day: 3, time: "10:00–11:00",
    level: "Любой уровень", count: 0, capacity: 1, price: 5500,
    description: "Одно занятие с тренером. Программа зависит от уровня игрока и выбранной техники." },
  { section: "Турниры", title: "Американо", station: "Нагатинская", day: 2, time: "12:00–14:00",
    level: "D+ / C", count: 6, capacity: 8, price: 3500,
    description: "В каждом раунде меняются партнёры и соперники. Итог зависит от суммы набранных очков." },
  { section: "Турниры", title: "Мексикано", station: "Терехово", day: 4, time: "17:00–19:00",
    level: "C / C+", count: 9, capacity: 12, price: 4000,
    description: "Составы следующего раунда зависят от текущих результатов. Взнос покрывает весь турнир." },
];

function dayOfEvent(offset: number) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date;
}

function price(event: Activity) {
  return event.price.toLocaleString("ru-RU", { minimumFractionDigits: Number.isInteger(event.price) ? 0 : 2 }) + " ₽";
}

function EventCard({ event, open }: { event: Activity; open: () => void }) {
  const date = dayOfEvent(event.day);
  const iso = date.toISOString();
  const [startTime, endTime] = event.time.split("–");
  if (event.section === "Игры") {
    return <CommunityGameCard
      title={event.title} month={formatDateMonthLabel(iso)} day={String(date.getDate())}
      weekday={formatWeekdayLabel(iso)} subtitleText={event.station + " · Корт №3"}
      timeText={event.time} levelText={event.level} isRatingGame={event.title === "Рейтинговая игра"}
      players={["Саша", "Аня", "Дима"].slice(0, event.count).map(name => ({ id: name, name, avatarUrl: "" }))}
      totalSlots={event.capacity} splitJoinPriceText={price(event)} ctaLabel="Условия"
      publishedText="Пример игры" onPlay={open}
    />;
  }
  const group = event.section === "Тренировки";
  return <CommunityTournamentCard variant={group ? "groupSchedule" : "default"} onOpen={open}
    card={{
      id: event.title, title: event.title, badgeLabel: event.section, subtitle: event.station,
      metaText: event.time, progress: event.count / event.capacity, imageUrl: "",
      isJoined: false, isFull: false, date: iso, startTime, endTime, level: event.level,
      participants: event.count, maxParticipants: event.capacity, stationLabel: event.station,
      tournamentTypeLabel: event.title, trainerName: group ? "Тренер клуба" : "Падл Хаб",
      ctaLabel: "Условия участия", priceLabel: price(event),
    }} />;
}

function ReviewCabinet() {
  const [section, select] = useState<Section>("Игры");
  const [active, show] = useState<Activity | null>(null);
  return <main className="review">
    <UserProfile profile={profile} openEditForm={() => {}} />
    <p className="review-note">Демонстрационный кабинет. Расписание и цены приведены для примера.
      Бронирование и оплата отключены.</p>
    <nav aria-label="Разделы кабинета">
      {sections.map(label => <button key={label} aria-pressed={section === label}
        onClick={() => select(label)}>{label}</button>)}
    </nav>
    <section className="review-list" aria-label={section}>
      {schedule.filter(item => item.section === section).map(event =>
        <EventCard key={event.title} event={event} open={() => show(event)} />)}
    </section>
    <Modal isOpen={!!active} title={active?.title ?? ""} onClose={() => show(null)} variant="dialog">
      {active && <div className="review-info">
        <strong>{dayOfEvent(active.day).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}, {active.time} мск</strong>
        <p>{active.station} · {active.level}</p>
        <p>{active.description}</p>
        <p>Свободно мест — {active.capacity - active.count} из {active.capacity}</p>
        <h3>К оплате за одного игрока</h3>
        <strong className="review-price">{price(active)}</strong>
        <p>Разовая онлайн-оплата при записи. В деморежиме счёт не создаётся и деньги не списываются.</p>
        <button onClick={() => show(null)}>Вернуться к расписанию</button>
      </div>}
    </Modal>
  </main>;
}

createRoot(document.getElementById("root")!).render(<ReviewCabinet />);
