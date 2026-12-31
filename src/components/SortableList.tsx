import {
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import {
  arrayMove,
  defaultAnimateLayoutChanges,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// ─── Types ───────────────────────────────────────────────────────────

interface LocalDragOrder {
  ids: string[];
  /** The serverIds snapshot when the drag happened */
  forServerIds: string[];
}

interface SortableEntry {
  id: string;
  sortOrder: string;
  /** Completed items are listed last and cannot be reordered. */
  dateCompleted?: string | null;
}

interface SortableListProps<T extends SortableEntry> {
  items: T[];
  /** The day this list shows. Dropping an item on it changes nothing. */
  date?: string;
  /**
   * For a list that is not of one day: keep the order of `items`, instead of
   * sorting them by `sortOrder`, and keep an item that is dropped on a day.
   */
  keepOrder?: boolean;
  onReorder: (itemIds: string[]) => void;
  onDragActiveChange?: (itemId: string | null) => void;
  onDropOnDate?: (itemId: string, date: string) => void;
  onDragOverDate?: (date: string | null) => void;
  children: (
    item: T,
    isDragging: boolean,
    dragAttributes: React.HTMLAttributes<HTMLElement>,
    dragListeners: DraggableSyntheticListeners,
  ) => React.ReactNode;
  completedChildren?: (
    item: T,
    isDragging: boolean,
    dragAttributes: React.HTMLAttributes<HTMLElement>,
    dragListeners: DraggableSyntheticListeners,
  ) => React.ReactNode;
}

// ─── Component ───────────────────────────────────────────────────────

export function SortableList<T extends SortableEntry>({
  items: allItems,
  date,
  keepOrder = false,
  onReorder,
  onDragActiveChange,
  onDropOnDate,
  onDragOverDate,
  children,
  completedChildren,
}: SortableListProps<T>) {
  const incompleteItems = useMemo(() => {
    const incomplete = allItems.filter((t) => !t.dateCompleted);
    if (keepOrder) return incomplete;
    // By byte, as the database does. Ties keep the server's order.
    return incomplete.sort((a, b) =>
      a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : 0,
    );
  }, [allItems, keepOrder]);
  const completedItems = useMemo(
    () => allItems.filter((t) => !!t.dateCompleted),
    [allItems],
  );

  // Local override for ordering — set synchronously during drag
  const [localOrder, setLocalOrder] = useState<LocalDragOrder | null>(null);
  const serverIds = useMemo(
    () => incompleteItems.map((t) => t.id),
    [incompleteItems],
  );

  // Use local override only if server data hasn't changed since the drag
  const ids =
    localOrder && localOrder.forServerIds === serverIds
      ? localOrder.ids
      : serverIds;

  const itemMap = useMemo(
    () => new Map(allItems.map((t) => [t.id, t])),
    [allItems],
  );

  const [activeId, setActiveId] = useState<string | null>(null);

  // Track pointer position during drag for drop-on-calendar detection
  const hoveredDateRef = useRef<string | null>(null);
  const pointerHandlerRef = useRef<((e: PointerEvent) => void) | null>(null);
  const pointerHandler = useCallback(
    (e: PointerEvent) => {
      const elements = document.elementsFromPoint(e.clientX, e.clientY);
      const calEl = elements.find((el) => el.closest("[data-calendar-date]"));
      const date =
        calEl?.closest<HTMLElement>("[data-calendar-date]")?.dataset
          .calendarDate ?? null;

      if (date !== hoveredDateRef.current) {
        hoveredDateRef.current = date;
        onDragOverDate?.(date);
      }
    },
    [onDragOverDate],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { delay: 200, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const id = String(event.active.id);
      setActiveId(id);
      onDragActiveChange?.(id);
      pointerHandlerRef.current = pointerHandler;
      document.addEventListener("pointermove", pointerHandler);
    },
    [onDragActiveChange, pointerHandler],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const draggedId = activeId;
      const calDate = hoveredDateRef.current;

      setActiveId(null);
      onDragActiveChange?.(null);
      onDragOverDate?.(null);
      hoveredDateRef.current = null;
      document.removeEventListener("pointermove", pointerHandler);
      pointerHandlerRef.current = null;

      const { active, over } = event;

      if (calDate && calDate === date) {
        setLocalOrder(null);
        return;
      }

      // Drop on calendar date
      if (calDate && draggedId) {
        setLocalOrder(
          keepOrder
            ? null
            : {
                ids: ids.filter((id) => id !== draggedId),
                forServerIds: serverIds,
              },
        );
        onDropOnDate?.(draggedId, calDate);
        return;
      }

      if (!over || active.id === over.id) {
        setLocalOrder(null);
        return;
      }

      const oldIndex = ids.indexOf(String(active.id));
      const newIndex = ids.indexOf(String(over.id));

      if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
        const newOrder = arrayMove(ids, oldIndex, newIndex);
        setLocalOrder({ ids: newOrder, forServerIds: serverIds });
        onReorder(newOrder);
      }
    },
    [
      activeId,
      date,
      keepOrder,
      ids,
      serverIds,
      onReorder,
      onDragActiveChange,
      onDropOnDate,
      onDragOverDate,
      pointerHandler,
    ],
  );

  const handleDragCancel = useCallback(() => {
    setActiveId(null);
    onDragActiveChange?.(null);
    onDragOverDate?.(null);
    hoveredDateRef.current = null;
    document.removeEventListener("pointermove", pointerHandler);
    pointerHandlerRef.current = null;
  }, [onDragActiveChange, onDragOverDate, pointerHandler]);

  // Safety cleanup: remove listener if component unmounts mid-drag
  useEffect(() => {
    return () => {
      if (pointerHandlerRef.current) {
        document.removeEventListener("pointermove", pointerHandlerRef.current);
        pointerHandlerRef.current = null;
      }
    };
  }, []);

  const activeItem = activeId ? itemMap.get(activeId) : null;

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {ids.map((id) => {
          const item = itemMap.get(id);
          if (!item) return null;
          return (
            <SortableItem key={id} id={id}>
              {({ isDragging, attributes, listeners }) =>
                children(
                  item,
                  isDragging || item.id === activeId,
                  attributes,
                  listeners,
                )
              }
            </SortableItem>
          );
        })}
      </SortableContext>

      <DragOverlay dropAnimation={null}>
        {activeItem ? children(activeItem, true, {}, undefined) : null}
      </DragOverlay>

      {/* Completed section — draggable (for cross-date drops) but not sortable */}
      {completedItems.length > 0 && (
        <div>
          {completedItems.map((item) => (
            <DraggableCompletedItem key={item.id} id={item.id}>
              {({ isDragging, attributes, listeners }) => {
                const render = completedChildren ?? children;
                return render(
                  item,
                  isDragging || item.id === activeId,
                  attributes,
                  listeners,
                );
              }}
            </DraggableCompletedItem>
          ))}
        </div>
      )}
    </DndContext>
  );
}

// ─── Sortable Item Wrapper ───────────────────────────────────────────

interface SortableItemProps {
  id: string;
  children: (props: {
    isDragging: boolean;
    attributes: React.HTMLAttributes<HTMLElement>;
    listeners: DraggableSyntheticListeners;
  }) => React.ReactNode;
}

function SortableItem({ id, children }: SortableItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id,
    animateLayoutChanges: ({ wasDragging, ...rest }) =>
      wasDragging
        ? false
        : defaultAnimateLayoutChanges({ wasDragging, ...rest }),
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0 : undefined,
  };

  return (
    <div ref={setNodeRef} style={style}>
      {children({ isDragging, attributes, listeners })}
    </div>
  );
}

// ─── Draggable Completed Item Wrapper ────────────────────────────────

interface DraggableCompletedItemProps {
  id: string;
  children: (props: {
    isDragging: boolean;
    attributes: React.HTMLAttributes<HTMLElement>;
    listeners: DraggableSyntheticListeners;
  }) => React.ReactNode;
}

function DraggableCompletedItem({ id, children }: DraggableCompletedItemProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id,
  });

  return (
    <div ref={setNodeRef} className={isDragging ? "opacity-0" : undefined}>
      {children({ isDragging, attributes, listeners })}
    </div>
  );
}
