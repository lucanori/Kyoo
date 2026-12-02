import { NavigationRouteContext } from "expo-router/react-navigation";
import {
	Component,
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { ReadyState } from "react-use-websocket";

import { Button, P } from "~/primitives";
import { useToken } from "~/providers/account-context";
import { getErrorRetry, isTransientOutageError } from "./error-utils";
import { useWebsockets } from "./websockets";

const OfflineContext = createContext(false);

export const useIsOffline = () => useContext(OfflineContext);

export const OfflineProvider = ({ children }: { children: ReactNode }) => {
	const { apiUrl } = useToken();
	const { readyState } = useWebsockets({
		filterActions: [],
		enabled: apiUrl !== "",
	});
	const connected = readyState === ReadyState.OPEN;

	const [offline, setOffline] = useState(false);
	useEffect(() => {
		if (connected) {
			setOffline(false);
			return;
		}
		const timer = setTimeout(() => setOffline(true), 7_000);
		return () => clearTimeout(timer);
	}, [connected]);

	return (
		<OfflineContext.Provider value={offline}>
			{children}
		</OfflineContext.Provider>
	);
};

type BoundaryProps = {
	offline: boolean;
	page?: string;
	resetKey?: string;
	fallback: (retry: () => void) => ReactNode;
	children: ReactNode;
};
type BoundaryState = { error?: unknown; pageFailed?: boolean };

// mounted boundaries of each screen, if they all fail the screen's error page
// is shown instead of a page with only offline sections.
const pages = new Map<string, Set<Boundary>>();

class Boundary extends Component<BoundaryProps, BoundaryState> {
	state: BoundaryState = {};
	private retrying = false;
	private mounted = false;

	private retry = async () => {
		const { error } = this.state;
		if (this.retrying || !isTransientOutageError(error)) return;
		this.retrying = true;
		try {
			const prepare = getErrorRetry(error);
			if (prepare) await prepare();
			if (this.mounted) {
				this.setState((current) =>
					current.error === error
						? { error: undefined, pageFailed: false }
						: null,
				);
			}
		} catch {
			// Keep the section fallback available for another retry.
		} finally {
			this.retrying = false;
		}
	};

	static getDerivedStateFromError(error: unknown) {
		return { error };
	}

	componentDidMount() {
		this.mounted = true;
		if (!this.props.page) return;
		const page = pages.get(this.props.page) ?? new Set();
		pages.set(this.props.page, page);
		page.add(this);
	}

	componentWillUnmount() {
		this.mounted = false;
		if (!this.props.page) return;
		const page = pages.get(this.props.page);
		page?.delete(this);
		if (page?.size === 0) pages.delete(this.props.page);
	}

	componentDidUpdate(prev: BoundaryProps, prevState: BoundaryState) {
		if (!this.state.error) return;
		if (prev.resetKey !== this.props.resetKey) {
			this.setState({ error: undefined, pageFailed: false });
			return;
		}
		if (prev.offline && !this.props.offline) {
			void this.retry();
			return;
		}
		if (this.state.error === prevState.error || !this.props.page) return;
		const page = [...(pages.get(this.props.page) ?? [])];
		if (page.every((x) => isTransientOutageError(x.state.error)))
			for (const x of page) x.setState({ pageFailed: true });
	}

	render() {
		const { error, pageFailed } = this.state;
		if (!error) return this.props.children;
		if (!isTransientOutageError(error) || pageFailed) throw error;
		return this.props.fallback(() => void this.retry());
	}
}

export const OfflineBoundary = (
	props: Omit<BoundaryProps, "offline" | "page">,
) => {
	const offline = useIsOffline();
	const page = useContext(NavigationRouteContext)?.key;
	return <Boundary offline={offline} page={page} {...props} />;
};

export const OfflineView = ({ retry }: { retry: () => void }) => {
	const { t } = useTranslation();
	return (
		<View className="flex-1 items-center justify-center py-20">
			<P className="text-center">{t("errors.connection")}</P>
			<Button className="mt-4" text={t("errors.try-again")} onPress={retry} />
		</View>
	);
};
