import { createContext, useCallback, useContext, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTenant } from "@/lib/tenant-context";
import { useAuth } from "@/hooks/use-auth";
import type { Location } from "@shared/schema";

interface LocationFilterContextType {
  locations: Location[];
  selectedLocationId: number | null;
  setSelectedLocationId: (id: number | null) => void;
  isLoading: boolean;
}

const LocationFilterContext = createContext<LocationFilterContextType>({
  locations: [],
  selectedLocationId: null,
  setSelectedLocationId: () => {},
  isLoading: false,
});

// NAV-3: the header filter is remembered per user and school in this browser.
const storageKey = (userId: string, tenantId: number) => `drivorata.locationFilter.${userId}.${tenantId}`;
function readStored(key: string | null): number | null {
  if (!key) return null;
  try {
    const n = parseInt(window.localStorage.getItem(key) ?? "", 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}
function writeStored(key: string | null, id: number | null) {
  if (!key) return;
  try {
    if (id == null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, String(id));
  } catch { /* storage unavailable: the filter just isn't remembered */ }
}

export function LocationFilterProvider({ children }: { children: React.ReactNode }) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { user } = useAuth();
  const key = user?.id && tenantId ? storageKey(user.id, tenantId) : null;
  const [selectedLocationId, setSelected] = useState<number | null>(() => readStored(key));
  const setSelectedLocationId = useCallback((id: number | null) => {
    setSelected(id);
    writeStored(key, id);
  }, [key]);

  const { data: locations = [], isLoading } = useQuery<Location[]>({
    queryKey: ["/api/tenants", tenantId, "locations"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/locations`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    enabled: !!tenantId,
  });

  // Switching school (or user) loads that pair's remembered choice.
  useEffect(() => {
    setSelected(readStored(key));
  }, [key]);

  // Clear a stale selection if the chosen location is no longer active (or
  // has been deleted). Prevents an invisible filter from silently narrowing
  // results when the header dropdown hides inactive locations.
  useEffect(() => {
    if (selectedLocationId == null) return;
    if (isLoading) return;
    const loc = locations.find((l) => l.id === selectedLocationId);
    if (!loc || loc.active === false) {
      setSelectedLocationId(null);
    }
  }, [locations, selectedLocationId, isLoading]);

  return (
    <LocationFilterContext.Provider value={{ locations, selectedLocationId, setSelectedLocationId, isLoading }}>
      {children}
    </LocationFilterContext.Provider>
  );
}

export function useLocationFilter() {
  return useContext(LocationFilterContext);
}
